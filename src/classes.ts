// Business entity outline for the chrome-extension task manager / productivity guide.
// Decisions: storage_decisions.md (storage & schema), timer_decisions.md (alarms & criteria),
//            inference_decisions.md (embedding & inference).
// Convention: snake_case fields, UUID string ids, ISO 8601 strings for JSON-safe persistence.
// Data-outline classes: fields use definite-assignment (`!`). Criteria classes additionally carry
// behavioral methods; instances are rehydrated after DB reads (methods are not persisted).

export type UUID = string; // globally unique id — survives future backend sync/merge

export type Embedding = Float32Array; // fixed length 384 — semantic vector of a page/goal (inference_decisions.md)

export type ISODateString = string; // ISO 8601 — JSON export/import safe

export type TimeOfDay = string; // "HH:MM" local time

// Minimal evaluation context passed by the timer to criteria.isSatisfied().
// Full shape is owned by the timer component; defined here so criteria classes compile.
export type CompletionContext = {
  dwell_seconds: number; // accumulated visible+focused time on the marking's page
  current_url: string; // current page URL (redirection checks)
  event_payload: unknown; // event_based details (DOM hit, query result)
  now: ISODateString;
};

export class Marking {
  // the user's explicit act of judging a page important — visiting a page alone never creates one
  id!: UUID;
  url!: string;
  description!: string;
  embedding!: Embedding; // semantic vector of the page (model-native 384-dim, inference_decisions.md)
  embedding_version!: string | null; // null = not yet embedded (pending); else embedder version that produced it
  created_at!: ISODateString; // recency tiebreak for text search + stats
  completion!: completion_criteria | null; // null = pure save (no completion rule)
  prefill_mode!: 'manual' | 'auto'; // form prefill trigger: on-demand [default] vs auto on page load (scraper_decisions.md)
  parameters!: parameter[]; // embedded (1:few) — always read with the marking, not a separate store
}

export class form_detail {
  // prefilled form data captured from the webpage, stored for future visits (marking must exist first)
  id!: UUID;
  marking_id!: UUID;
  label!: string;
  value!: string;
  data_type!: string;
  DOM_path!: string; // path to the form element in the DOM structure of the webpage.
}

export type completion_criteria =
  | time_based_criteria
  | event_based_criteria
  | redirection_based_criteria;

export class time_based_criteria {
  kind!: 'time';
  time_period!: number; // time period in seconds
  heartbeat_interval!: number; // dwell sampling interval in seconds, user-set per marking (15–60)
  reset_mode!: 'zero' | 'subtract'; // post-success dwell reset: to 0, or subtract time_period (clamp >= 0)

  isSatisfied(ctx: CompletionContext): boolean {
    return ctx.dwell_seconds >= this.time_period;
  }
}

export class event_based_criteria {
  // NOT built in v1 — future scope (kept so schema/consumers don't need reshaping later)
  kind!: 'event';
  DOM_path!: string;
  event_identifier!: string; // event identifier such as click, hover, scroll, etc.
  query!: string;

  isSatisfied(_ctx: CompletionContext): boolean {
    // TODO: define event matching semantics
    return false;
  }
}

export class redirection_based_criteria {
  kind!: 'redirection';
  target_url!: string; // user-decided page (captured from active tab, or pasted); task succeeds on reaching it
  navigation_mode!: 'auto_only' | 'from_marking'; // (i) strict auto-redirect only [default] | (ii) any navigation initiated from marking page — user chooses at creation
  parameters!: parameter[]; // TODO: parameter-aware matching

  isSatisfied(ctx: CompletionContext): boolean {
    return ctx.current_url === this.target_url;
  }
}

// Fields-only shape storage persists (methods are never written to IndexedDB).
export type PersistedCriteria =
  | Omit<time_based_criteria, 'isSatisfied'>
  | Omit<event_based_criteria, 'isSatisfied'>
  | Omit<redirection_based_criteria, 'isSatisfied'>;

// Rebuild class instances (with methods) from plain records read out of IndexedDB.
export function hydrateCriteria(raw: PersistedCriteria): completion_criteria {
  switch (raw.kind) {
    case 'time':
      return Object.assign(new time_based_criteria(), raw);
    case 'event':
      return Object.assign(new event_based_criteria(), raw);
    case 'redirection':
      return Object.assign(new redirection_based_criteria(), raw);
    default:
      throw new Error('unknown criteria kind');
  }
}

export class parameter {
  is_static!: boolean; // was `static` — reserved-word conflict in class bodies
  data_type!: string;
  value_type!: string;
  static_value!: unknown;
  global_variable!: string; // name of the global variable read at runtime when not static
}

export class alarm {
  // A scheduled reminder tied to a marking. Two kinds, discriminated by schedule_id:
  // - dependent (schedule_id set): fires at timestamp on cycle_days (1-based nth day of each
  //   schedule cycle), repeats with the cycle
  // - standalone (schedule_id null): fires at timestamp on concrete dates;
  //   deleted only after ALL date x time combinations have fired
  id!: UUID;
  marking_id!: UUID;
  schedule_id!: UUID | null;
  timestamp!: TimeOfDay[]; // times of day the alarm fires on each applicable day
  cycle_days!: number[] | null; // dependent only: 1-based day numbers within the schedule cycle
  dates!: ISODateString[] | null; // standalone only: concrete dates ("YYYY-MM-DD")
  goal_id!: UUID;
}

export class alarm_log {
  // task-instance log — a row per alarm firing; survives alarm deletion; status resolved once outcome known
  id!: UUID;
  alarm_id!: UUID;
  marking_id!: UUID; // denormalized at fire time so history stays self-contained
  fired_at!: ISODateString;
  status!: 'pending' | 'success' | 'failure'; // pending at fire; success/failure after completion deadline
}

export class goal {
  // represents broader goals and objectives that are associated with user's life, work, or personal development. These goals can be linked to multiple markings and events, providing a higher-level context for the user's activities and achievements.
  id!: UUID;
  embedding!: Embedding; // semantic vector of the goal (same model as markings, inference_decisions.md)
  embedding_version!: string | null; // null = pending; else embedder version that produced it
  goal_description!: string;
  time_period!: number; // time period in days
}

export class bookmark {
  id!: UUID;
  marking_id!: UUID;
  parent_goal_id!: UUID | null;
  goal_desc!: string; // goal for particular page being bookmarked, this can be used to track the user's progress towards specific objectives or milestones related to the bookmarked content.
  suggested_time!: ISODateString;
}

export class schedules {
  // chronological sequence of alarms for a goal; alarms reference back via schedule_id (no inline array)
  id!: UUID;
  goal_id!: UUID;
  cycle!: number; // cycle in days — how often the sequence of events repeats over time
}

export class user {
  id!: UUID;
  email!: string;
  username!: string;
}
