# Companion Extension (Element Picker + Crawler) — Decisions

Status: **core settled** (§1–§4 final; open items in §5)
Applies to: `scraper_decisions.md` (element picker + crawler branch moved out), `orchestrator_decisions.md` (protocol: picker messages removed, `open_companion` added), `development_plan.md` (P3 shrinks, P7 deep-link item), `classes.ts` (no change)

**Effort boundary:** the companion extension itself is a **separate effort** (separate repo/build). This doc is the boundary spec + handoff — the main extension builds only the UI integration (§3). Nothing else in the main-ext plan depends on the companion existing.

---

## 1. Settled decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Component identity | **Companion extension** — a second Chrome extension owning the **element picker** and the **crawler branch** of site retrieval. Migrated from `scraper_decisions.md` (§1.14–16, §4, §2b); their behavior specs are preserved verbatim in §2 below |
| 2 | Relationship to main extension | Two independently installable extensions. No shared code, no shared storage, no co-publish requirement (Chrome Web Store validates nothing about a referenced extension — hardcoding its ID is allowed; `externally_connectable` may declare an ID that doesn't exist yet) |
| 3 | v1 integration | **Deep-link only.** Main extension probes whether the companion is installed, then opens the companion's **main panel in a new tab**. User works in the companion panel and returns. **No data crosses the bridge in v1** |
| 4 | ID stability | Both manifests pin a fixed **`key`** → both extension IDs stable from day one (dev and store). Companion ID stored in main extension's `meta` settings (config constant; user-paste fallback for dev builds) |
| 5 | Store timing | Companion may be unpublished when main ships — no store-policy blocker. Probe fails → UI degrades (button disabled). If ID must be locked before companion is public: upload companion as **unlisted** first |
| 6 | Future integration | Full **bridge protocol** (§4) — shared schema file, versioned envelope, RPC both directions. **Not v1**; specified now so neither side builds against a moving target |
| 7 | Content-script collision | Companion's picker runs its own content script on the same page as the main extension's scraper script. Selection-clicks vs main's **click probe** is a known watch item (§4) — resolution deferred to the bridge phase; not built in v1 |

---

## 2. Migrated specs (from `scraper_decisions.md` — now companion-owned)

### 2.1 Element picker

- **Ownership:** companion extension sub-module (was scraper §1.14). On-demand mode, activated by message; page otherwise untouched. Same DOM machinery / path builder as form capture (decision 10 format).
- **Behavior (scraper §1.15):** single select. On click:
  1. **Auto-drill** — while the picked element has exactly one element child, descend (unwraps wrapper-div soup), re-evaluate.
  2. **Serialize** tag + `id` + `class` only (no full attribute dump) to **depth 3** + leaf text.
  3. **Overflow check** — content-bearing branches past depth 3 → prompt the user to pick a more specific element (stay in picker mode, loop).
  4. **Emit** `dom_path` covering the full chain root → drilled element, via the same path builder as form capture.
- **Conflicts (scraper §1.16):** while active: hover-highlight outline + cursor; **ESC cancels**; normal observation resumes on exit. (Click-probe suppression belonged to the single-bundle assumption — now a cross-extension watch item, §4.)
- **Consumers (scraper §8):** general utility; wiring for event-criteria config / manual field add / crawler rules attaches later, via the bridge (§4) + UI affordances in the main extension.
- **Future:** multi-select picker, richer attribute dump (scraper §9) — companion's call.

### 2.2 Picker flow (scraper §4, updated for the split)

```
main-ext UI (panel): "select element" action
      │
      ▼  (future: bridge RPC `picker_activate` — §4; v1: user opens companion panel via §3 deep-link)
companion content script  [picker mode ON]
      · hover → highlight outline follows cursor
      · ESC → cancel, mode OFF
user clicks a div
      │
      ▼
1. auto-drill while single element child
2. serialize tag + id + class, depth ≤ 3, leaf text
3. overflow → prompt "pick a more specific element" → loop
4. emit dom_path (root → drilled) + tag + id + class + subtree + text
      │
      ▼
[mode OFF]  ──(future)──► bridge `picker_result` ──► main extension routes to consumer
```

- **Output shape** (stable contract, both v1 manual use and future bridge):
  `selection = { dom_path, tag, subtree, text }`; `subtree node = { tag, id?, class?, text?, children[] }`.

### 2.3 Crawler branch (scraper §2b)

```
site-retrieval pipeline
├── (a) fromTab   [main extension — unchanged]  content script reads the live page
└── (b) crawl     [COMPANION — this doc]       retrieve content WITHOUT opening a tab
          interface: retrieveContent(url, mode: 'tab' | 'crawl') → PageContent
          notes: plain fetch = no JS render (SPA limitation) — may need
                 offscreen rendering then; approach decided when the
                 particular task is revealed (companion open item, §5)
```

- Both branches produce the same `PageContent` shape so consumers don't care which path ran.
- Main extension no longer ships the typed stub — when it needs crawled content it requests it over the bridge (§4, future) or the companion provides it standalone (v1).

---

## 3. v1 integration — deep-link only (the only part built in this plan)

```
main-ext UI button "Companion / Element tools"
      │
      ▼
SW: probe  { type: 'bridge_hello', bridge_v }  ──sendMessage──► companionId
      │
      ├─ resolves        → chrome.tabs.create({ url: 'chrome-extension://<id>/panel.html' })
      ├─ rejects / timeout → button visibly DISABLED (not installed / wrong ID)
      └─ never: error page, unhandled rejection, hang
```

- **Probe must precede open** — opening `chrome-extension://<id>/…` of a non-installed extension yields a browser error page; we never do that.
- **Message is fire-and-forget** (no envelope expected in v1 — the companion need only *exist*; it may reply `{ok:true}` or nothing).
- **ID config:** constant in build config + `meta` settings override (user paste) for dev builds where IDs differ.
- **Manifest:** main extension carries **no new permissions** for this (`tabs.create` on a `chrome-extension://` URL needs none beyond existing). `externally_connectable` in *both* manifests is **future-only** (§4) — not required for probe/open, declared when the bridge lands.

---

## 4. Future bridge protocol (NOT v1 — specified for forward-compatibility)

Shared schema in the shared repo location both sides can import (monorepo if/when merged; otherwise a copied `bridge_protocol.ts` whose spec is this section):

```ts
type BridgeEnvelope<T> =
  | { ok: true;  protocol: 'companion-bridge'; bridge_v: number; request_id: string; data: T }
  | { ok: false; protocol: 'companion-bridge'; bridge_v: number; request_id: string; error: BridgeError };

type BridgeError = { code: 'unknown_type' | 'bad_payload' | 'timeout' | 'unsupported_version' | 'internal'; message: string };
```

**Rules:**
1. `protocol` + `bridge_v` declared on both sides via `externally_connectable`; receiver rejects unknown protocol / incompatible major version with `unsupported_version` — never a hang, never a silent misread.
2. One discriminated `BridgeMessage` union, both directions:
   - companion → main: `picker_result`, `picker_cancelled`, `crawler_content` (PageContent)
   - main → companion: `picker_activate`, `crawl_request { url, mode }`, `picker_query`
3. `request_id` on everything expecting a reply; caller-side pending table with timeout (same pattern as the internal orchestrator RPC).
4. Payload types re-use existing contracts verbatim (`PageSignals`, `PageContent`, `selection`, `form_detail`, `captured_field`) — no parallel definitions.
5. **Plain JSON only** on the wire — no `Float32Array` (vectors stay inside the main extension; base64 if ever needed, per export/import).
6. **Crawl is main-initiated:** main sends `crawl_request`, companion replies `PageContent` (RPC, not push).
7. **Handshake:** `bridge_hello { bridge_v }` before each flow; unreachable → feature disabled, never blocks marking/search.
8. **Content-script collision:** while companion picker is active it must signal main's click probe to suppress (or probe ignores clicks while a bridge `picker_active` flag is set) — decided at bridge build time.

---

## 5. Open items (owned by this component / companion effort)

- **Companion panel design + build** — separate effort; only its existence + pinned ID matter to this plan.
- **Crawler task + approach** — the particular use case behind branch (b); fetch vs offscreen-rendered crawl decided when revealed.
- **Picker consumers wiring** — event-criteria config, manual field add, crawler rules (each needs a main-ext UI affordance + bridge message).
- **Bridge build** — `externally_connectable` both sides, schema file, timeouts, picker/click-probe collision rule (§4.8).

(`data_type` enrichment and form recapture stay with the main extension's scraper — `scraper_decisions.md` §8.)

## 6. Amendments applied to other files

| File | Change |
|---|---|
| `scraper_decisions.md` | §1.12 bundle drops picker; §1.14–16 + §4 + §2b + picker/crawler open items → moved here; §6 message shapes drop `picker_*` |
| `orchestrator_decisions.md` | §3 protocol drops `picker_*`, adds `open_companion`; §1.5 no picker pending entries; §4 flows; §6 open items re-pointed here |
| `development_plan.md` | Scope drops picker/crawler; P3 shrinks; P7 gains deep-link item; P8 checklist; repo layout gains `companionLink` surface |
| `classes.ts` | No change — `event_based_criteria.DOM_path` stays; its config UI attaches later via the bridge |
