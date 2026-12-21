# Content Retrieval & Page Scraper Component — Decisions

Status: **core settled** (§1–§7 final; open items in §8 — recapture, orchestrator wiring, data_type enrichment)
Amended: **element picker + crawler branch moved out** to `companion_decisions.md` (separate extension effort); main extension builds neither.
Applies to: `classes.ts` (`Marking.prefill_mode` added), `storage_decisions.md` (§4 prefill cross-ref, §5 new row, §7 open item resolved)

---

## 1. Settled decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Component identity | **Page-reading edge** — observes the DOM and extracts ephemeral data. Thin adapters only (storage decision 15): no durable I/O, no vector computation (inference owns), no scheduling (timer owns) |
| 2 | Retrieval branches | **Content-script retrieval only** (the default — from the already-loaded user site). The tab-less **crawler branch moved to the companion extension** (`companion_decisions.md` §2.3); this component no longer ships its stub |
| 3 | Injection | **Static `manifest.content_scripts`**, http(s), `document_idle`, **top frame only** (v1). Always ready → PageSignals exist at page-open as inference's stage 2 needs. Iframe forms/signals out of scope (mostly sensitive embeds anyway) |
| 4 | PageSignals | Per `inference_decisions.md` §2 — extracted by this component at page open; **re-extracted on SPA route change**; sent to SW, cached in `chrome.storage.session` keyed by `tabId` (SW writes session; content script never touches storage) |
| 5 | Route observer | In-page `pushState` / `replaceState` / `hashchange` / `popstate` hooks → re-extract signals → message SW to refresh the tab's session cache. Full loads handled by normal injection |
| 6 | Form capture timing | **At mark time only** (lazy). Mark action → SW requests extraction → content script scans the *live DOM* → `form_details[]` returned → created with the marking. Unmarked visits cost nothing (storage decision 6 spirit) |
| 7 | Sensitive-field policy | **Excluded entirely — never captured, never prefilled**: passwords, one-time-codes, credit-card number/CSC (matched via `type`, `autocomplete`, name/id heuristics). `form_details` only ever holds non-sensitive values |
| 8 | Prefill trigger | **Per-marking config `prefill_mode: 'manual' | 'auto'` (default `'manual'`)** on `Marking`. `'auto'` → fill on page open when a marking exists (`getByUrl`); `'manual'` → fill on user demand (panel action). Both modes: **never overwrite a non-empty field**; React/Vue-safe fill (native value setter + `input`/`change` events) |
| 9 | Label derivation (capture) | Priority: `<label for>` → wrapping label → `aria-label` → `placeholder` → preceding text node. `data_type` inferred from `type` + `autocomplete` (email/tel/url/name/address…) |
| 10 | DOM_path matching | Primary = stored `DOM_path` (robust CSS path: stable `id`/class ancestry, `nth-of-type` fallback, depth-capped). Fallback on miss (SPA re-render) = label + name heuristic match |
| 11 | Navigation observation | **SW `chrome.webNavigation`** (transition types catch HTTP redirects + meta-refresh → powers `auto_only` strictness) **+ content-script click probe** reporting in-page initiations → powers `from_marking`. Adds `webNavigation` permission at build time |
| 12 | Bundle structure | **Single scraper content script**: signals extractor + route observer + mark-time form scanner + prefill applier + click probe. **Element picker moved to the companion extension** (its own content script — `companion_decisions.md` §2.1); **overlay is not ours** (UI component owns its script); navigation is SW-side. Message shapes = draft in §6, final wiring = orchestrator |
| 13 | Frame scope | Top frame only, v1 (see §9 for `all_frames`) |
| 14 | Element picker | **Moved to the companion extension** — ownership, behavior (auto-drill, depth-3 serialization, overflow prompt, ESC), and conflicts are preserved in `companion_decisions.md` §2.1–2.2. This component no longer contains picker code, picker messages, or click-probe suppression for it (cross-extension collision is the companion's watch item) |

---

## 2. Retrieval pipeline

```
site-retrieval pipeline (edge of this component)
└── fromTab  [ONLY PATH in main extension]  content script reads the live, already-loaded page
          · signals at page open / route change
          · form scan at mark time
          · prefill apply
          · click probe

(crawler branch — tab-less retrieval — lives in the companion extension:
 see companion_decisions.md §2.3; both produce the same PageContent shape)
```

---

## 3. Capture & prefill flows

**Mark flow:** mark action (UI surface) → SW: `extract_forms` → content script scans live DOM (non-sensitive fields only, label rules §1.9) → `form_details[]` → SW creates marking (inference supplies vector + `embedding_version`).

**Prefill flow:** page open / user demand → SW: `markingRepo.getByUrl` → if marking exists → `form_details[]` → content script applies fill:
1. match by `DOM_path`; fallback = label+name heuristic
2. skip non-empty fields (never overwrite)
3. skip anything failing the sensitive check (defense in depth — rows shouldn't exist, but re-check)
4. native setter + `input`/`change`/`blur` dispatch for framework-controlled inputs
5. `prefill_mode: 'auto'` fills at load; `'manual'` fills only on demand

**Capture scope note:** snapshot at mark time — fields the user fills *after* marking aren't captured until a future recapture (§8).

---

## 4. Element picker

**Moved to the companion extension** — full spec (auto-drill, depth-3 serialization, overflow loop, ESC, output contract `selection`) preserved in `companion_decisions.md` §2.1–2.2. No picker code, activation messages, or results flow through this component; future wiring arrives via the bridge (`companion_decisions.md` §4).

---

## 5. Architecture

```
┌─ page (top frame) ──────────────────────────────────────┐
│  scraper content script (single bundle, static inject)   │
│   ├─ signals extractor   (page open + route change)      │
│   ├─ route observer      (pushState/hashchange/popstate) │
│   ├─ form scanner        (on SW request, at mark time)   │
│   ├─ prefill applier     (on SW request)                 │
│   └─ click probe         (reports initiations)           │
└──────────────┬──────────────────────────────────────────┘
               │ plain-object messages (draft §6)
               ▼
   Service Worker ── webNavigation events (redirects, transitions)
     ├── orchestrator routes messages (planned separately)
     ├── scraper-adjacent: session cache (signals/tab), form_details via storage
     ├── inference: embedForMarking / embedForContext
     └── storage → IndexedDB
```

---

## 6. Message shapes (draft — orchestrator finalizes)

```
content script → SW
  { type: 'signals',        signals: PageSignals }        // page open
  { type: 'route_change',   signals: PageSignals }        // SPA navigation
  { type: 'click_probe',    target_url, ts }              // from_marking evidence

SW → content script
  { type: 'extract_forms' }        → reply { type: 'forms_result', fields: captured_field[] }
  { type: 'prefill', fields: form_detail[] }
                                  → reply { type: 'prefill_result', filled, skipped }

captured_field = { label, DOM_path, data_type, value }   // mirrors form_detail, pre-persist
```

Picker messages (`picker_activate` / `picker_result` / `picker_cancelled`) were removed — they belong to the companion extension's own content script; future cross-extension wiring is specified in `companion_decisions.md` §4.

**Dev page bridge (P3 acceptance)** — localhost-only (`localhost`/`127.0.0.1`,
origin must equal the page's own) so the fixture page can drive the flows with
buttons instead of a DevTools console:

```
page → content script (window.postMessage)
  { source: 'pg-dev', id, action: 'mark' { description?, prefill_mode? }
                        | 'extract' | 'prefill' }
content script → page (window.postMessage)
  { source: 'pg-dev-reply', id, result }   // result = the RPC envelope,
                                           // or an error envelope / timeout note
```

The bridge forwards `mark` (with `location.href`) and `dev_scraper` to the
existing SW routes — no new SW messages. Real sites fail the hostname gate.

---

## 7. Amendments applied to other files

| File | Change |
|---|---|
| `classes.ts` | `Marking.prefill_mode!: 'manual' \| 'auto'` added (default `'manual'`) |
| `storage_decisions.md` | §4 prefill row cross-ref; §5 `prefill_mode` row; §7 scraper open item → resolved here |

---

## 8. Open items (owned by this component)

- **Form recapture** — updating a marking's `form_details` for fields filled after mark time (manual "re-scrape forms" action?) — not v1. Re-marking the same URL already recaptures (upsert replaces `form_details` when extraction succeeds — orchestrator §4.1 / storage §4); only a dedicated in-place recapture button stays out of scope.
- **Message shapes** — final routing/protocol = orchestrator component.
- **`data_type` enrichment** — richer typing beyond `type`/`autocomplete` heuristics if prefill needs it.

(Crawler task/approach and picker consumers moved to `companion_decisions.md` §5 — companion effort.)

## 9. Future (explicitly not v1)

- `all_frames: true` for same-origin iframe forms/signals.
- "Filled by extension" affordance (UI component's call).
- Signals freshness beyond route changes (content mutation observation).

(Element picker multi-select / richer attribute dump, and crawler implementation details, are now the companion extension's future scope — `companion_decisions.md` §5.)
