# Development Plan

Status: **v1 build plan** — derived from the five settled decisions docs (`storage_decisions.md`, `timer_decisions.md`, `scraper_decisions.md`, `inference_decisions.md`, `orchestrator_decisions.md`) plus the boundary doc `companion_decisions.md`, and `classes.ts`.
Convention: every phase ends with acceptance criteria; nothing merges without them. Open items in the decisions docs are pulled into the phase that needs them.

---

## 1. Scope (v1)

- Explicit markings (goal linking, bookmarks), form capture + prefill
- Semantic search (context mode + text mode), local embeddings
- Alarms (dependent + standalone), time/redirection criteria, dwell tracking, alarm_log
- Single scraper content script (signals, route observer, prefill, click probe) — **no element picker, no crawler** (companion extension, separate effort)
- Orchestrator: routing, bootstrap, chrome-event wiring
- Surfaces: mark button, popup/side panel search, alarm overlay + OS toast, **companion deep-link** (probe → open companion panel in a tab; disabled when not installed)

**Not v1:** implicit markings, event-based criteria (schema reserved), **element picker + crawler branch (companion extension — see `companion_decisions.md`)**, **cross-extension bridge protocol (specified, future)**, hybrid/ANN search, iframe forms, backend sync, ports/streaming.

---

## 2. Repository layout

```
legacy project/
├── manifest.json                 # MV3: alarms, storage, notifications, webNavigation, host_permissions (model host)
├── package.json / tsconfig.json  # TypeScript build (esbuild/vite — pick at scaffold)
├── src/
│   ├── classes.ts                # business entities (exists — source of truth for types)
│   ├── components/
│   │   ├── storage/              # idb wrapper, repos, change events, migrations, export/import
│   │   ├── search/               # token index, vector table, lazy rebuild
│   │   ├── inference/            # embedder API, model delivery, re-embed scan
│   │   ├── timer/                # alarms reconcile, criteria eval, dwell, attribution
│   │   └── scraper/              # SW-side handlers + content script bundle
│   ├── orchestrator/
│   │   ├── protocol.ts           # ExtMessage union + envelope (§3 of orchestrator doc)
│   │   ├── router.ts             # type → handler, request_id pending table
│   │   ├── lifecycle.ts          # bootstrap order, chrome event subscriptions
│   │   └── sessionCache.ts       # PageSignals per tabId (chrome.storage.session)
│   ├── surfaces/                 # popup, side panel, overlay, mark button, companionLink (UI decisions doc pending)
│   └── sw.ts                     # entry: calls orchestrator bootstrap
└── *_decisions.md                # settled specs (input to every phase)
    # incl. companion_decisions.md — boundary spec for the separate companion
    # extension (element picker + crawler); only its deep-link is built here
```

---

## 3. Phases

Dependency graph (build left → right; parallel tracks noted):

```
P0 scaffold ─► P1 storage ─┬─► P5 search ────────┐
                           ├─► P4 inference ──────┤
              P2 orchestrator ─► P3 scraper ──────┼─► P6 timer ─► P7 UI ─► P8 integration
                           └──────────────────────┘
```

### P0 — Scaffold (½ day)

- [x] `manifest.json`: MV3, service worker entry, static content script (http/https, `document_idle`, top frame), permissions `alarms | storage | notifications | webNavigation`, `host_permissions` for the model host
- [x] TypeScript build pipeline producing SW + content-script bundles
- [x] Wire `classes.ts` into the build; strict mode on

**Accept:** extension loads unpacked, SW starts, content script injects on any https page.

### P1 — Storage component (2–3 days)

- [x] `idb` wrapper + schema versioning in `meta` store; migrations framework
- [x] Repos: `userRepo, goalRepo, markingRepo, bookmarkRepo, alarmRepo, alarmLogRepo, scheduleRepo, formDetailRepo` — CRUD, typed lookups (`getByUrl`, `getByGoalId`, `getByScheduleId`, time-window on `timestamp`), transactions
- [x] Cascade policy: goal delete → schedules → alarms → alarm_log (one transaction); markings kept
- [x] Change events: `onMarkingsChanged`, `onAlarmsChanged`, … (pub/sub)
- [x] Export/import (vectors base64-packed both directions)
- [x] Unit tests: round-trip export/import, cascade delete, `Float32Array` integrity

**Accept:** all schema tables from storage §3 readable/writable; export → wipe → import restores byte-equivalent vectors.

### P2 — Orchestrator skeleton (1–2 days, parallel with P1 tail)

- [x] `protocol.ts`: `ExtMessage` union (scraper §6 + UI drafts), envelope types, `request_id` helpers
- [x] `router.ts`: dispatch table, try/catch envelope, pending table with timeouts, unknown-type error
- [x] `lifecycle.ts`: bootstrap order (orchestrator §1.7), chrome-event subscriptions with stub handlers
- [x] `sessionCache.ts`: write on `signals`/`route_change`, clear on `tabId` close
- [x] `sw.ts` entry wiring

**Accept:** SW boots clean; echo-RPC test message round-trips; unknown type returns `{ok:false}`; session cache set/get/clear per tab.

### P3 — Scraper component (2 days)

- [ ] Content-script bundle: signals extractor (PageSignals contract), route observer (`pushState/replaceState/hashchange/popstate`)
- [ ] Mark-time form scanner: label priority, `DOM_path` builder, sensitive-field exclusion, `data_type` heuristics
- [ ] Prefill applier: path match → label fallback, never overwrite, native setter + events, defense-in-depth sensitive re-check
- [ ] Click probe
- [ ] SW side: `extract_forms` / `prefill` handlers + `webNavigation` transition capture
- [ ] Confirm bundle contains **no** picker/crawler code (moved to companion — `companion_decisions.md`)

**Accept:** on a test form page — capture at mark, prefill on demand + auto mode, click probe reports `from_marking` navigations, no sensitive field ever stored.

### P4 — Inference component (3–5 days, two spikes first)

- [ ] **Spike A (quality):** gold set (15–20 markings + expected top-5), Node harness, MiniLM-L6-v2 q8 vs bge-small-en-v1.5 q8, P@5/MRR vs keyword baseline → picks model
- [ ] **Spike B (technical):** transformers.js + ONNX in MV3 SW (cold load, warm ms, reload after 30s idle), Cache Storage ~16MB R/W, fetch + SHA-256 verify
- [ ] Model delivery: slim package, install-time download + repair-on-demand, `embedder_version` export
- [ ] API: `warm()`, `ensureModel()`, `embedForMarking`, `embedForGoal`, `embedForContext`
- [ ] Mark-time failure path: `embedding_version: null` on failure; derived re-embed scan (chunked, yielding) for `null/≠ current`
- [ ] Tune input construction per spike (excerpt cap, field order, truncation ≈ 256)

**Accept:** benchmark verdict recorded; embed < 100ms warm per sentence; kill SW mid-download → repair works; pending record becomes searchable after recovery scan.

### P5 — Search component (2 days, after P1, parallel with P3/P4)

- [ ] Token index (url + description), vector table (`Float32Array(384)`, `embedding_version` filter), brute-force cosine top-k
- [ ] Lazy build on first query, dirty-flag via storage change events, debounced rebuild
- [ ] API: `searchByText(q,k)`, `searchByVector(vec,k)` → ids + scores only
- [ ] Recency tiebreak on equal scores (`created_at`)

**Accept:** 5k synthetic corpus: query < 50ms after warm index; deleting a marking removes it from next query results without manual invalidation.

### P6 — Timer component (4–5 days, after P1 + P2)

- [ ] Alarm scheduling: dependent (`cycle_days` 1-based) + standalone (`dates`), `timestamp[]` expansion; `chrome.alarms` reconcile on bootstrap (create missing / prune orphaned)
- [ ] Standalone deletion only after all date × time combos fired
- [ ] Fire handler: `alarm_log` row (pending, denormalized `marking_id`) → focus detection → OS toast (unfocused) / `alarm_alert` overlay (focused) — overlay render itself is P7
- [ ] Criteria evaluation: `hydrateCriteria()` → `isSatisfied(ctx)`; time window `[fire, fire+time_period]`, dwell accrual (visible+focused, deduped per marking, heartbeat 15–60s) in `chrome.storage.session`; failure at window end (revertible)
- [ ] Attribution flow: outside-window prompt → accept → criteria runs on session → `failure→success`
- [ ] Redirection: `current_url` from webNavigation + click_probe, `auto_only` / `from_marking` strictness; no-criteria → end-of-day permanent failure
- [ ] Post-success `reset_mode` (zero / subtract, clamp ≥ 0)
- [ ] Missed-alarm consolidation prompt on browser start
- [ ] Unit tests: cycle-day math, window boundaries, reset clamping, standalone deletion rule

**Accept:** time criteria task completes end-to-end with a fake clock; missed alarms consolidated after browser restart; alarm_log survives alarm deletion.

### P7 — UI surfaces (4–6 days, **blocked on a UI decisions doc**)

- [ ] Mark button (capture-current-tab target URL, mark flow trigger)
- [ ] Popup / side panel: text search + context search, spinner while embedding, goal/bookmark browsing
- [ ] Overlay content script: `alarm_alert` render, attribution prompt, dwell progress (conveys visible+focused rule)
- [ ] Alarm ack / attribution accept / `dwell_heartbeat` messages
- [ ] Companion deep-link button: probe `bridge_hello` to pinned companion ID → `tabs.create` panel URL; visibly disabled when probe fails; ID config constant + `meta` override (`companion_decisions.md` §3)
- [ ] Manual `extract_forms` demand path

**Accept:** mark → suggestion → alarm fires → complete task → search finds it, without touching devtools. Companion installed → button opens its panel in a new tab; absent/wrong ID → button disabled, no error page, no unhandled rejection.

### P8 — Integration & hardening (2–3 days)

- [ ] Badge counts on change events
- [ ] End-to-end checklist: install fresh (model download in background) → mark → search both modes → alarm lifecycle both kinds → export/import
- [ ] SW cold-restart drills: kill SW during each flow, verify recovery (alarms reconcile, re-embed scan, session cache intact)
- [ ] Failure-injection: model host unreachable, IndexedDB blocked, tab closed mid-form-scan, **companion not installed / wrong ID** — every path degrades, none hangs
- [ ] Deep-link drill: companion present → probe succeeds → panel opens in tab; absent → disabled state; both manifests carry pinned `key` (stable IDs)
- [ ] Log review: structured router logs clean of unhandled rejections

**Accept:** full checklist green on a fresh profile; all decisions-doc open items either closed or explicitly carried to future scope.

---

## 4. Cross-cutting rules

- **Never block a save** (inference decision 10) — every write path tolerates downstream failure.
- **Every RPC replies** (envelope or timeout) — surfaces never hang.
- **Thin adapters** — content scripts send plain objects; no durable I/O, no IDB access outside storage.
- **Storage never computes; inference produces; search consumes.**
- **Decisions docs are the spec** — behavior changes go into the owning `*_decisions.md` first, then code.

## 5. Risks / watch items

| Risk | Mitigation |
|---|---|
| ONNX-in-MV3 perf/lifetime surprises | Spike B before P4 build-out; keeper only if cold spinner proves annoying |
| Semantic search loses to keyword baseline | Spike A gate — fix input construction before shipping embeddings |
| MV3 SW kill mid-flow (dwell, re-embed) | All ephemeral state in `chrome.storage.session`; re-embed resumable via version scan |
| UI undecided blocks P7 | P3–P6 all surface-independent; UI decisions doc can proceed in parallel |
| Companion ID mismatch (dev path vs store, or unpublished companion) | Pin `key` in both manifests; probe before open; button disabled on failure; companion may upload unlisted first to lock ID (`companion_decisions.md` §1.5) |
| `chrome.alarms` 30s granularity | No sub-minute scheduling in v1 (accepted) |

## 6. Milestone summary

| Milestone | Phases | Est. |
|---|---|---|
| M1 — data foundation | P0 + P1 + P2 | ~1 wk |
| M2 — page edge + semantics | P3 + P4 + P5 | ~1.5 wk |
| M3 — task engine | P6 | ~1 wk |
| M4 — user-facing + hardening | P7 + P8 | ~1.5 wk |

**Total: ~5 weeks** single-dev, spikes included (P3 shrank after the picker/crawler split to the companion extension). M1 and M2 are partially parallelizable.
