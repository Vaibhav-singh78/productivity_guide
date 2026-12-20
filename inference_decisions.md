# Inference & Content Edge Component — Decisions

Status: **core settled** (§1–§5 final; open items in §7 — model pick via spike, exact input caps, keeper)
Applies to: `classes.ts` (rename `domain` → `embedding`, dim 124 → 384, `embedding_version` added), `storage_decisions.md` (amendments cross-referenced in §5)

---

## 1. Settled decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Component identity | **Semantic encoder** — turns page/goal content into vectors representing conceptual meaning. Feature hashing explicitly rejected (hostname/path bags are not semantics; future flows assume true meaning) |
| 2 | Boundary | Pure computation: signals in → `Float32Array` out. Never touches IndexedDB (storage stores), never schedules (timer), never ranks (search consumes). *"Storage never computes; inference produces; search consumes"* |
| 3 | Signals ownership | **Scraper produces `PageSignals`** (content-script adapter, ephemeral: messages + session cache only); **inference defines the contract** (§2) |
| 4 | Embedder | **Local semantic model** — transformers.js + ONNX Runtime (WASM). Hosted API ruled out: page text must never leave the device, and a client extension has no safe place for an API key (no backend in v1) |
| 5 | Where it runs | **Module inside the single MV3 service worker** — not a separate worker (child workers die with the SW: no persistence gain), not content scripts (per-tab load, thin-adapter violation), not offscreen (keeper deferred, §7). API seam allows worker/keeper upgrade later without touching callers |
| 6 | Model delivery | **Slim package + one-time download.** Package ships code + ONNX runtime + tokenizer (~5MB compressed, **no weights**). ONNX weights (~16MB compressed / 23MB raw) downloaded **on install (background) + repair-on-demand**, SHA-256-verified, cached in **Cache Storage** (survives SW kills). Model host pinned via `host_permissions`. Remote *data* only — runtime stays bundled (store remote-code policy) |
| 7 | Model | Default **`all-MiniLM-L6-v2` q8** (384-dim, symmetric similarity); challenger `bge-small-en-v1.5` q8. Final pick = gold-set benchmark (§6). English-primary; occasional Hindi may degrade — accepted for v1 |
| 8 | Dimension | **384** — model-native (was 124; no projection/truncation). Memory: 7.3MB @5k corpus, non-issue |
| 9 | Context trigger | **Two-stage.** Stage 1 *warm-up*: tab created/activated events wake the SW and load the model from disk. Stage 2 *compute*: panel/shortcut open embeds that tab's cached signals → search. **Omnibox focus is not observable** (no Chrome API) — accepted platform limit; tab events are its proxy. Display surface (panel vs popup vs overlay) = UI component's |
| 10 | Mark-time failure | **B — save never blocks.** Embed fails → marking created with `embedding_version: null`; vector filled by derived re-embed (§3). Text mode works immediately; context mode silent until vector lands |
| 11 | Corpus consistency | Per-record **`embedding_version: string \| null`** + `meta.current_embedder_version`. `null` = pending (never embedded); `≠ current` = stale (model upgrade → re-embed). **Search's vector index skips non-matching records** (cleaner than scoring placeholders). One field serves mark-failure recovery, model upgrades, and cross-device sync |
| 12 | Pending-state storage | **No separate job store.** Pending/stale records are *derived* by scanning `embedding_version` (2–5k in-memory scale; matches search's lazy-rebuild pattern). `chrome.storage.session` "in-flight jobs" alone insufficient — session clears on browser restart |
| 13 | Heavy jobs | Whole-corpus re-embed (model upgrade) is **chunked**: N records per slice, yield between slices so the SW keeps serving messages; resumable via the same version scan |
| 14 | Goal embeddings | Same model; input = `goal_description`; `goal` carries the same `embedding_version` field |
| 15 | Public API | `warm()`, `ensureModel()`, `embedForMarking(PageSignals)`, `embedForGoal(text)`, `embedForContext(PageSignals)`, exported `embedder_version`. Callers see only this — internals swappable later |

---

## 2. PageSignals contract (inference defines, scraper produces)

```ts
type PageSignals = {
  url: string;                // full URL
  hostname: string;           // "github.com"
  path_segments: string[];    // ["react", "docs", "use-state"]
  title: string;              // <title> / og:title
  meta_description: string;   // <meta name=description> / og:description
  text_excerpt: string;       // first ~1000 chars of visible main text (scraper cap)
  language?: string;
};
```

- **Ephemeral only**: sent over messages; cached in `chrome.storage.session` keyed by `tabId` until panel-open; cleared on tab close / browser restart. No durable store (storage decision 15: thin adapters).
- **Embedder input text** = `title + meta_description + text_excerpt` (concatenation; whether to append the URL string, field order/weights, exact excerpt cap, token truncation ≈ 256 — all **open items**, tuned in the §6 spike).
- **Context flow**: page open → scraper extracts signals → session cache → panel/shortcut open → `embedForContext` → `searchByVector` → hydrate → render.
- **Mark flow**: mark action → scraper supplies signals + form details → `embedForMarking` → `markingRepo.create({ ..., embedding, embedding_version: current })`.

---

## 3. Failure mechanics (decisions 10–12 detail)

Mark-time embed failure (model not yet downloaded, load failure, OOM, offline repair):

1. `markingRepo.create` proceeds with `embedding_version: null` — placeholder never read by search (it skips by version, not by vector content).
2. Text mode: unaffected (url/description are stored).
3. Context mode: record skipped until embedded.
4. Recovery: derived scan (SW wake, panel-open idle, browser start) → embed → write vector + version **through the storage API**.
5. Same path serves `null` (install-before-download) and `≠ current` (post-upgrade stale records).

---

## 4. Architecture

```
tab content scripts (scraper) ──PageSignals──► session cache (per tab)
side panel / popup ──"embed + search"───────────────────┐
                                                        ▼
                    Service Worker (single, per extension)
                    ├── inference module ──loads──► Cache Storage (~16MB ONNX)
                    │     warm() on tab events (stage 1)
                    │     embed on panel/mark (stage 2)
                    ├── search module   (cosine top-k; skips version-mismatched records)
                    └── storage module ──► IndexedDB (vectors stored by storage)
```

- Rejected alternatives: hosted API (§1.4), model in content script, separate worker, offscreen keeper (deferred to §7).

---

## 5. Amendments applied to other files

| File | Change |
|---|---|
| `classes.ts` | `domain` → `embedding` (Marking, goal); `embedding_version: string \| null` added to both; `Embedding` comment 124 → 384; header references this doc |
| `storage_decisions.md` | decision 10: dim 124 → 384; decision 9: context-mode cross-ref; decision 14: base64 vector export note; §3 index wording; §5 rename/version/dim rows; §6 cross-user future note; §7 inference open item → resolved here |

---

## 6. Spike plan (before / while building)

**Quality benchmark (picks the model):**

1. **Gold set** (user, ~15–20 min): 15–20 real markings + per-context expected top-5 ids; 3–5 hard negatives (same-site-unrelated, keyword-overlap-different-topic).
2. **Harness** (Node + transformers.js — same code path as the extension): production-identical text construction → embed → cosine top-k for `all-MiniLM-L6-v2` q8 vs `bge-small-en-v1.5` q8.
3. **Metrics**: Precision@5 (primary), MRR, **vs keyword-overlap baseline** — the real bar: if semantic can't beat keywords on our pairs, fix input construction first.
4. **Verdict**: clear winner → pick; within noise → MiniLM (smaller); both lose to baseline → retune inputs and re-run.
5. Same harness: 5 Hindi snippets → degradation sanity (no crash, sane similarities).

**Technical spike (validates delivery/runtime):**

- transformers.js + ONNX **in MV3 SW**: cold load time, warm inference ms (single-thread WASM, expected ~13ms/sentence), reload after 30s idle wake.
- Cache Storage: write/read ~16MB file from SW.
- Fetch + SHA-256 verify from the pinned host with `host_permissions`.
- Results inform: panel spinner UX, whether the keeper is needed, install-time download viability.

---

## 7. Open items (owned by this component)

- **Model pick** — gold-set benchmark (§6); default expectation `all-MiniLM-L6-v2`.
- **Input text construction** — exact excerpt cap, field order/weights, URL inclusion, token truncation — tune in spike.
- **Keeper** — offscreen document only if the cold spinner proves annoying (WebGPU path would land here too).
- **Spinner UX** — panel/UI component owns rendering while `embedForContext` runs.

## 8. Future (explicitly not v1)

- **Server / cross-user vectors**: embeddings are a *local derived cache*, not syncable truth — encoders differ across parties; a future server re-embeds synced text (`url`, `description`) with its canonical encoder. No schema change needed when that day comes.
- **Hybrid search** (typed query → embedding → vector alongside token index) — storage decision 9 already reserves this as future.
- **Multilingual model** if Hindi becomes first-class (larger artifact; revisit tiny-multilingual candidates then).
- **WebGPU / worker isolation** — behind the same API seam if measurements demand it.
