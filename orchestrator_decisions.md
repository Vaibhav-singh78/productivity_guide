# Orchestrator Component — Decisions

Status: **core settled** (§1–§5 final; open items in §6 — UI message shapes, overlay registration, push channel)
Applies to: `storage_decisions.md` §7 open item (resolved here), `scraper_decisions.md` §6/§8 message shapes (finalized here)

---

## 1. Settled decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Component identity | **Composition root + message router** inside the single MV3 service worker. Owns no data and no domain logic — wiring, routing, and lifecycle only. The sole module that imports every other component |
| 2 | Layering | Surfaces (content scripts, popup, side panel, overlay) ↔ **orchestrator** ↔ components (storage, search, inference, timer, scraper-SW). Components never import each other; cross-component flows are sequenced by the orchestrator |
| 3 | RPC style | **Promise-based `chrome.runtime.sendMessage`** with envelope `{ ok: true, data } \| { ok: false, error }`. One request → one reply. No ports in v1 (streaming deferred, §5) |
| 4 | Protocol ownership | `protocol.ts` — single discriminated-union `ExtMessage` type. Finalizes scraper draft §6; UI component's messages live here too. Unknown `type` → typed error reply, never a hang |
| 5 | Request correlation | Fire-and-forget messages (`signals`, `click_probe`, `open_companion`, …) need no reply. RPC messages reply via envelope. **Async multi-reply flows** (alarm alert) carry a `request_id`; orchestrator holds pending entries keyed `request_id + tabId`, resolved on the follow-up message or timeout. (Picker RPCs left the protocol — companion extension, `companion_decisions.md`) |
| 6 | Session cache ownership | Orchestrator owns the **signals/tab cache** in `chrome.storage.session` (content script sends `signals`/`route_change` → orchestrator writes; SW-only, storage decision 15). Timer owns dwell accumulators; inference owns in-flight job markers — each component writes its own session keys |
| 7 | Bootstrap sequence | Deterministic SW init, in order: storage open/migrate → repos + change events → search (subscribes dirty) → inference (`ensureModel()` kicked off async) → timer **reconcile** `chrome.alarms` against DB (idempotent: create missing, prune orphaned) → subscribe chrome events → register `onMessage` last |
| 8 | Chrome event wiring | Orchestrator subscribes and dispatches: `alarms.onAlarm` → timer; `tabs.onCreated` / `tabs.onActivated` → inference warm-up (stage 1); `tabs.onUpdated(complete)` → auto-prefill; `tabs.onRemoved` → signals-cache clear; `webNavigation.onCommitted` → scraper navigation evidence → redirection criteria; `windows.onFocusChanged` → timer focus detection; `notifications.onClicked` → focus Chrome window; `runtime.onMessage` → router |
| 9 | Badge | State-count computation triggered by storage change events → `chrome.action.setBadgeText`. Orchestrator wires the subscription; counting logic stays in storage/timer |
| 10 | Error handling | Router wraps every handler in try/catch → `{ ok: false, error }`; structured log with `type`, `tabId`, duration. Every RPC always replies or times out — no surface left hanging |
| 11 | Failure isolation | Component init failure (e.g., model download down) degrades that path only — orchestrator starts everything else; recovery is the inference derived-scan on next wake |
| 12 | Out of scope | Criteria evaluation, embeddings, indexing, CRUD logic, UI rendering — all belong to owning components. Orchestrator never interprets payload contents |

---

## 2. Architecture

```
popup / side panel / overlay content script / scraper content script
        │  plain-object messages (protocol.ts)
        ▼
┌─ Service Worker (single, per extension) ─────────────────────────┐
│  orchestrator                                                   │
│   ├── protocol.ts    ExtMessage union + envelope types          │
│   ├── router.ts      type → handler; request_id pending table   │
│   ├── lifecycle.ts   bootstrap order; chrome event subscriptions│
│   └── sessionCache   PageSignals keyed by tabId (session)       │
│        │                                                        │
│        ▼  wires (one-way, orchestrator → component)             │
│  storage ── search ── inference ── timer ── scraper (SW side)   │
│    │                                                      │     │
│    ▼                                                      ▼     │
│  IndexedDB                              content scripts (edge)  │
└─────────────────────────────────────────────────────────────────┘
```

- **Bootstrap order matters:** `onMessage` registers last so no message arrives against half-built components.
- **Timer reconcile** covers chrome.alarms not surviving browser restart; overdue alarms then fire on startup and are consolidated into the missed-alarms prompt (timer_decisions.md).

---

## 3. Message protocol

Finalizes `scraper_decisions.md` §6. All messages are plain objects; `type` is the discriminant.

```
content script → SW
  // fire-and-forget (no reply)
  { type: 'signals',         signals: PageSignals }      // page open
  { type: 'route_change',    signals: PageSignals }      // SPA navigation
  { type: 'click_probe',     target_url, ts }            // from_marking evidence
  // RPC (envelope reply)
  { type: 'extract_forms',  request_id }  → { ok, data: { fields: captured_field[] } }
  { type: 'prefill',        request_id, fields: form_detail[] }
                                            → { ok, data: { filled, skipped } }

UI (popup / side panel / overlay) → SW   // all RPC, envelope reply
  search:    'search_by_text' { q, k } | 'search_context' { tab_id?, k }
  marking:   'mark' { url, ... } | 'marking_update' | 'marking_delete'
  browse:    'goal_*' / 'bookmark_*' CRUD
  timer:     'alarm_ack' | 'attribution_accept' | 'dwell_heartbeat'
  data:      'export' | 'import'
  misc:      'badge_refresh' | 'open_companion' { target: 'panel' }
             // dev diagnostic (echo precedent, P3 acceptance): 'dev_scraper'
             // { action: 'extract' | 'prefill', tab_id? } — drives the scraper
             // flows from a content-script console context until the UI
             // surface lands in P7. Because a sender never receives its own
             // runtime.sendMessage, the SW console instead calls the flows
             // directly via `globalThis.__pg` (devConsole.ts, assigned in
             // sw.ts): __pg.mark({ description, url?, prefill_mode?, tab_id? }),
             // __pg.extract({ tab_id? }), __pg.prefill({ tab_id? }),
             // __pg.signals({ tab_id? }) — same trust as DevTools, unreachable
             // from pages/content scripts. Spike A gold-set collection
             // (inference_decisions §6): __pg.tabs() lists cached-signal tabs,
             // successful marks stash {id, url, description, signals} into
             // chrome.storage.session, __pg.gold() exports the stash.
             // deep-link: SW probes companionId (bridge_hello), then
             // chrome.tabs.create('chrome-extension://<id>/panel.html') —
             // disabled UI state when probe fails. See companion_decisions.md §3

SW → content script
  { type: 'extract_forms' }             (also usable as push)
  { type: 'prefill', fields }
  { type: 'alarm_alert', payload }       // overlay render (focused-window case)

SW → UI
  // v1: fire-and-forget replies only; push channel is an open item (§6)
  { type: 'alarm_fired', focus_context } / { type: 'changed', entity }
```

**Correlation rule:** every message whose reply arrives in a *later* message or drives a *later* push (`alarm_alert`) carries `request_id`; router keeps a pending table with timeout. Cross-extension messages (companion bridge) are specified in `companion_decisions.md` §4 — not part of this protocol in v1.

---

## 4. Sequenced flows

The orchestrator's real job — each flow is a fixed handler that calls components in order:

1. **Mark:** UI `mark` → scraper `extract_forms` (to tab) + signals from sessionCache → `inference.embedForMarking` → `markingRepo.upsertWithForms` (marking + form_details in one transaction) → change event → search index dirty → reply. Embed failure never blocks the save (inference decision 10). Re-mark of an already-marked URL upserts the existing row — description/prefill_mode updated, embedding reset to pending re-embed, created_at/completion/parameters kept — and `form_details` are replaced only when extraction succeeded (storage §4; failed extraction never destroys stored forms).
2. **Context suggestions:** UI `search_context` → signals for active tab from sessionCache → `embedForContext` → `search.searchByVector` → ids → hydrate via storage → reply.
3. **Alarm fire:** `alarms.onAlarm` → timer creates `alarm_log` (pending) + denormalized `marking_id` → `windows.getLastFocused()` → unfocused → `chrome.notifications`; focused → `alarm_alert` to active tab's overlay → dwell window starts (time criteria) → deadline evaluation → `alarm_log.status` success/failure → badge refresh. Attribution flow triggered by later `attribution_accept`.
4. **Auto-prefill:** `tabs.onUpdated(complete)` → `markingRepo.getByUrl` → `prefill_mode: 'auto'` → send `prefill` to tab (skip if marking absent).
5. **Redirection evidence:** `webNavigation.onCommitted` (transition types) + `click_probe` messages → forwarded to timer as `CompletionContext.current_url` input → `isSatisfied` → `failure → success` on hit.
6. **Recovery on wake:** bootstrap derived-scan for `embedding_version: null/≠ current` → chunked re-embed with yields between slices (inference decision 13) → write through storage API.
7. **Export/import:** UI `export`/`import` → storage repo layer (base64-pack vectors) → envelope reply.

---

## 5. Future (explicitly not v1)

- **Ports / streaming** — re-embed progress, live dwell counters; add `chrome.runtime.connect` alongside the promise envelope when needed.
- **Push channel to UI** — beyond one-shot replies (depends on UI component's surface model).
- **Iframe messaging** — `all_frames` is out of scope (scraper §9); protocol assumes top frame.
- **Cross-tab coordination** — multi-tab alarm surfaces if they ever arise (multi-tab picker is the companion's concern).
- **Worker/keeper upgrade** — if inference moves behind a keeper or worker, orchestrator rewires at the API seam only (inference decision 5).

---

## 6. Open items (owned by this component)

- **UI message shapes** — popup/side-panel/overlay RPC set above is a draft; finalize with the UI component when it's designed (its own decisions doc).
- **Overlay registration** — UI owns the overlay content script; manifest entry + routing of `alarm_alert` to it pending that component.
- **Push channel choice** — ports vs watching `chrome.storage.session` change events, decided with UI.
- **Timeouts** — `request_id` pending-table timeout values (alarm ack) tuned during build.
- **Companion ID config + probe** — pinned `key`/ID constant, `meta` settings override, probe → `tabs.create` wiring and disabled-state rule (`companion_decisions.md` §3); `externally_connectable` + bridge messages only when the bridge phase starts (`companion_decisions.md` §4).
- **Badge count rules** — exact counts per state (pending/success/failure today) to be specified with storage/timer.
- **`chrome.idle` / `contextMenus`** — not required by any settled decision; add only if a component claims them.
