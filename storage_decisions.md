# Storage Component — Decisions & Schema Changes

Status: **settled** (this section of the development guide is final; open items are listed at the end)
Applies to: `classes.ts` (revised accordingly)

---

## 1. Settled decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Durable store | **IndexedDB**, accessed only through the storage component, wrapped with **`idb`** (~1.5KB thin async wrapper; we write our own repo layer) |
| 2 | Ephemeral runtime state | **`chrome.storage.session`** — active timer run, dwell accumulators, in-flight jobs. Cleared on browser restart by design |
| 3 | Component boundary | Content scripts / popup / side panel **never touch IndexedDB** — they message the service worker. (Content-script web storage APIs resolve to the page's origin, not the extension's.) |
| 4 | Layering | Components → **Storage API** (repos + search + change events) → IndexedDB. No component reaches into IndexedDB directly |
| 5 | Scale target | 2–5k markings, ~3–5× related entities (alarms, bookmarks, …). All fits in memory |
| 6 | Marking semantics | A marking = **user's explicit act of judging a page important**. Visiting/scraping a page does **not** create one. Implicit markings = future scope; v1 stores explicit only; schema does not preclude adding them later |
| 7 | Search component | **Separate component** (module inside the service worker), split from storage. Owns derived in-memory indexes only; truth stays in storage |
| 8 | Index lifecycle | Indexes **lazy-built on first query** (not at SW boot), **dirty-tracked** via storage change events, rebuild debounced/coalesced on next query. No persisted index blob in v1 |
| 9 | Search modes | **Context mode** (page open): current-page embedding → cosine top-k over marking vectors. **Text mode** (no page / typed query): token index. Hybrid = future, no schema change needed |
| 10 | Vectors | `Float32Array` of length **384** stored directly on the marking record (structured clone). Similarity = **brute-force cosine** (no ANN library at this scale) |
| 11 | Naming: alarm vs event | In this domain, alarm = event. **`alarm` is the name used everywhere**; bare `event` identifier avoided (browser global conflict) |
| 12 | Activity history | **Basic `alarm_log` store** — append-only rows (who fired, when). Room to grow into fuller stats later |
| 13 | ID scheme | **UUID strings** for all entity ids — backend/account sync confirmed; local-first extension, server handles only select tasks. Numeric IDs would be painful to merge across devices later |
| 14 | Backup | JSON export/import of all stores (both directions). No decision needed beyond schema being JSON-safe (ISO strings, no `Date` asymmetry) |
| 15 | Content-script contract | Content scripts are thin adapters: they observe the page and send/receive plain objects over messages; all durable reads/writes happen in the SW |

---

## 2. Internal organization

```
components (timer, search, inference, scraper, UI surfaces)
        │  only talk to
        ▼
Storage API  (storage component, inside the service worker)
  ├── repositories: userRepo, goalRepo, markingRepo, bookmarkRepo,
  │                 alarmRepo, alarmLogRepo, scheduleRepo, formDetailRepo
  │                 (CRUD + typed lookups + transactions + migrations)
  ├── change events: onMarkingsChanged, onAlarmsChanged, …  (pub/sub)
  └── meta store: schema version
        ▼
IndexedDB (durable truth)   +   chrome.storage.session (ephemeral runtime)
```

**Search component contract** (separate module):

```
search component
  ├── subscribes to storage change events → marks index dirty
  ├── on query: if cold/dirty → markingRepo bulk-read → rebuild indexes
  └── API: searchByText(q, k), searchByVector(vec, k)  → returns marking_ids + scores
                                              (storage hydrates full records)
```

- Storage never computes embeddings; inference produces them, search consumes them.
- Search holds **no full marking records** long-term — only derived index entries (ids + scores).

---

## 3. Object stores & indexes

| Store | Key | Indexes |
|---|---|---|
| `users` | `id` (UUID) | `email` |
| `goals` | `id` (UUID) | — (goal count is small; scan fine) |
| `markings` | `id` (UUID) | `url` (unique), `created_at` (recency) |
| `bookmarks` | `id` (UUID) | `marking_id`, `parent_goal_id` |
| `alarms` | `id` (UUID) | `timestamp` (time-window ticks), `goal_id`, `marking_id`, `schedule_id` |
| `alarm_log` | `id` (UUID) | `alarm_id`, `fired_at` |
| `schedules` | `id` (UUID) | `goal_id` |
| `form_details` | `id` (UUID) | compound `[marking_id + DOM_path]` |
| `parameters` | — | **embedded inside marking** (1:few, no separate store) |
| `meta` | fixed | schema version, settings |

**Derived (in-memory, search component — not persisted):**

| Index | Built from | Serves |
|---|---|---|
| Vector table | markings' `embedding: Float32Array(384)` | context-mode suggestions |
| Token index | markings' `url` + `description` | text-mode search |

**Cascade/transaction policy:** deleting a goal runs in one transaction → remove its schedules → their alarms → alarm_log rows; bookmarks are removed or detached; **markings are kept** (they are page entities, reusable across goals). Same pattern for marking removal (form_details cascade, parameters embedded).

---

## 4. Query flows (marking access)

Rule: **stored by storage, provided by storage, referenced by search.**

| Scenario | Path |
|---|---|
| Mark / re-mark | UI (mark button) → SW: scraper supplies form details, inference supplies vector → `markingRepo.upsertWithForms` — `url` is unique (§3), so an unseen url creates the row, an already-marked url updates that row (description/prefill_mode, embedding reset to pending) and replaces `form_details` only when extraction succeeded — a failed extraction never destroys stored forms |
| Context suggestions | content script → SW: inference vector → `search.searchByVector` → ids → hydrate |
| Text search | popup/side panel → SW: `search.searchByText` → ids → hydrate |
| Browse by goal | UI → SW: `bookmarkRepo.getByGoalId` → join markings |
| Form prefill | content script → SW: `markingRepo.getByUrl` → `form_details[]` → content script fills DOM. **Requires marking to already exist** (no marking → no prefill) |
| Completion / timer tick | timer (in SW): `alarmRepo` time-window → `markingRepo.getById` → evaluate criteria → update + append `alarm_log` |
| Progress rollup | UI → SW: goal → bookmarks → markings (+ alarm_log) |

---

## 5. Schema changes applied to `classes.ts`

| Change | Rationale |
|---|---|
| All ids → `UUID` (`string`) | Decision 13 (future backend sync/merge) |
| `float[124]` → `type Embedding = Float32Array` | Was invalid TypeScript; fixed length documented, enforced at creation |
| `Datetime`, `time` → `ISODateString` / `TimeOfDay` (`string`) | Was invalid TypeScript; ISO 8601 strings keep JSON export/import symmetric (a `Date` exports to string but doesn't import back as `Date`) |
| `alarm.schedule_id: UUID \| null` added | Alarm → schedule reference (child→parent, consistent with marking/goal refs) |
| `schedules.events: alarm[]` **removed** | Inline embedding replaced by reference above; query = `alarmRepo.getByScheduleId` |
| `alarm_log` class added (basic) | Decision 12: append-only occurrence history (`id`, `alarm_id`, `fired_at`), designed to grow |
| `form_detail` detached from `Marking` | Now a standalone store with `marking_id` + compound index `[marking_id + DOM_path]`; accessed via marking lookup |
| `parameters` stay embedded in `Marking` | 1:few relationship, always read with the marking — no separate store |
| `parameter.static` → `is_static` | `static` is a class modifier keyword; renamed to avoid identifier conflict (same spirit as alarm/event) |
| `bookmark.goal_desc: number` → `string` | Type was wrong for a description field (name and comment both say "goal for particular page being bookmarked") |
| `alarm.repetion` → `repetition`; `redirection_based_criteria.Url` → `url`; `schedules.Day` casing normalized | Typo / casing fixes |
| `marking.created_at` added | Needed for recency tiebreak in text search + stats (implied by search design) |

---

## 6. Explicitly out of scope (v1) / future

- Implicit markings (auto-created from visits) — schema won't preclude
- Persisted index blob for instant cold-start search (rebuild-on-query accepted for now)
- Full-text stemming/library; hybrid search; ANN vectors
- Rich activity stats on top of `alarm_log`
- Backend sync mechanics (schema is ready: UUIDs, ISO strings)

## 7. Open items (owned by other components)

- **Timer:** MV3 `chrome.alarms` granularity (min 30s), dwell tracking in `chrome.storage.session`, completion-criteria evaluation rules
- **Inference:** what produces the 384-dim embedding (model choice — biggest open technical question)
- **Scraper:** form extraction pipeline, when `form_details` are captured
- **Orchestrator:** message routing, SW wake/rebuild orchestration, component wiring
