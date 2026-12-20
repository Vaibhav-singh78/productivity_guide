# Timer Component — Decisions

Status: **settled** — all decisions final.

## Settled

- **Scope:** scheduler (`chrome.alarms`) + dwell tracker + completion evaluator. No user-facing countdown in v1.
- **Future scope (noted, not built):** visible countdown / pomodoro session timer ("D"); `event_based_criteria` (class kept in schema, not built in v1).
- **Alarm = task:** an alarm is a call for user indulgence. Every trigger whose marking has completion criteria is a **task instance**; **both success and failure are logged** (`alarm_log.status: pending → success | failure`).
- **Two alarm kinds**, discriminated by `schedule_id`:
  - **Dependent** (`schedule_id` set): fires at `timestamp` on `cycle_days` — **1-based** nth day of each schedule cycle; repeats with the cycle.
  - **Standalone** (`schedule_id` null): fires at `timestamp` on concrete `dates`.
- **Standalone deletion:** only **after ALL date × time combinations have fired**.
- **Missed alarms:** browser closed at fire time → on browser start, user is **prompted with all missed alarms** (overdue `chrome.alarms` fire on startup; consolidated prompt).
- **`alarm_log`:** denormalize `marking_id` at fire time; rows survive alarm deletion; `status` records per-trigger task outcome.
- **`repetition` dropped**; **`cycle_days` numbering:** day = 1 is the first day of the cycle.
- **`Marking.completion` optional** (`| null`) — pure save allowed. `completed_at` **dropped** — outcomes live in `alarm_log.status`.
- **No-criteria + alarm:** opening the associated page is enough. **Failure at end of day, permanent** — no attribution/revert (attribution only applies when marking has completion criteria).
- **Criteria are behavioral entities:**
  - `kind` discriminant; `isSatisfied(ctx)` on criteria classes; storage persists fields only; timer rehydrates via `hydrateCriteria()`.
  - All task/window logic (window, failure, attribution, revert, reset) **modularized inside the criteria class** — other criteria keep their own semantics.
- **Time-based task model:**
  - **Window ("timezone")** = `[fire time, fire time + time_period]`. Example: fires 12:00, criteria 30 min → window 12:00–12:30.
  - **Failure** at window end; **revertible**.
  - **Dwell:** visible + focused only; background tabs never count; same marking in two tabs dedupes; accrues **only toward a claimable task** (live window or accepted attribution). UI must convey the visible+focused rule later.
  - **Attribution flow:** page opened outside window → prompt *"attribute this visit to missed alarm X?"* (or a provisioned future alarm Y) → user accepts → criteria checking runs on that session → satisfied → `failure → success` (or future task → success). Same flow for missed and future.
  - **Post-success reset:** user-chosen per criteria (`reset_mode: 'zero' | 'subtract'` — subtract `time_period` from cumulative, **clamped ≥ 0**).
  - **Heartbeat interval:** `heartbeat_interval` on criteria, user-set per marking, 15–60 s.
- **Alarm alert UX (dual surface):**
  - Chrome window **not focused** → OS toast (`chrome.notifications`, needs `notifications` permission).
  - Chrome window **focused** → in-page overlay (content script, active tab).
  - Toolbar popup **not used** for firing — `action.openPopup` needs a user gesture an alarm event doesn't carry (Chrome policy, researched).
  - Focus detection: `chrome.windows.getLastFocused()` in SW; UI component owns rendering, timer emits "alarm fired" + focus context.
- **Redirection-based completion (settled):**
  - **Setting `target_url`:** capture-current-tab primary (user is on target page → extension action → "use as redirect target"), paste-in-form fallback.
  - **Strictness user-choosable** at creation: `navigation_mode: 'auto_only'` (strict — only HTTP/meta/JS auto-redirects from marking page) **[default]** or `'from_marking'` (any navigation initiated from marking page, click or redirect).
  - **Failure deadline:** end of day (revertible via standard attribution flow — it has criteria).
- **No-criteria failure moment:** `pending → failure` at **end of day**; permanent (no revert) — settled.
- **Badge:** state counts on the extension icon (settled "fine"); partial/progress badge idea dropped unless revisited.
