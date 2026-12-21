/**
 * Message protocol — orchestrator_decisions.md §3 (single discriminated union).
 * `type` is the discriminant; every RPC replies with an Envelope or times out.
 * Shapes marked "draft" are finalized with their owning component
 * (UI drafts: orchestrator §6 open item; scraper replies: finalized P3).
 */
import type { form_detail } from '../classes';
import type { CapturedField } from '../components/scraper/forms';
import type { ExportBundle } from '../components/storage/exportImport';
import type { PageSignals } from '../components/inference/signals';

export type { CapturedField };

export type RpcErrorCode =
  | 'unknown_type'
  | 'bad_payload'
  | 'handler_error'
  | 'timeout'
  | 'not_implemented';

export type RpcError = { code: RpcErrorCode; message: string };

/** One request → one reply (orchestrator §1.3). */
export type Envelope<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: RpcError };

export function okEnvelope<T>(data: T): { ok: true; data: T } {
  return { ok: true, data };
}

export function errEnvelope(
  code: RpcErrorCode,
  message: string,
): { ok: false; error: RpcError } {
  return { ok: false, error: { code, message } };
}

let requestCounter = 0;

/** Correlation id for deferred replies (pending table keyed request_id + tabId). */
export function newRequestId(): string {
  requestCounter += 1;
  return `${Date.now().toString(36)}-${requestCounter}`;
}

// ─── content script → SW ───────────────────────────────────────────────

/** Fire-and-forget: page open. Writes session cache (no reply). */
export type SignalsMessage = { type: 'signals'; signals: PageSignals };

/** Fire-and-forget: SPA route change. Refreshes session cache (no reply). */
export type RouteChangeMessage = { type: 'route_change'; signals: PageSignals };

/** Fire-and-forget: in-page navigation initiated from a marking (P6 evidence). */
export type ClickProbeMessage = {
  type: 'click_probe';
  target_url: string;
  ts: string;
};

/** Reply to SW `extract_forms` — resolves the pending request_id. */
export type FormsResultMessage = {
  type: 'forms_result';
  request_id: string;
  fields: CapturedField[];
};

/** Reply to SW `prefill` (P3) — resolves the pending request_id. */
export type PrefillResultMessage = {
  type: 'prefill_result';
  request_id: string;
  filled: number;
  skipped: number;
};

// ─── SW → content script (outbound; not routed by the router) ──────────

export type ExtractFormsRequest = { type: 'extract_forms'; request_id: string };
export type PrefillRequest = {
  type: 'prefill';
  request_id: string;
  fields: form_detail[];
};
/** Overlay render for the focused-window alarm case (P7). */
export type AlarmAlertPush = { type: 'alarm_alert'; payload: unknown };

// ─── UI (popup / side panel / overlay) → SW — all RPC ──────────────────

/** Dev/diagnostic round-trip used by the P2 acceptance test. */
export type EchoMessage = { type: 'echo'; payload?: unknown };

/** Dev/diagnostic (P3 acceptance, echo precedent): drive the scraper flows
 *  directly from the SW console until the UI surface lands in P7. */
export type DevScraperMessage = {
  type: 'dev_scraper';
  action: 'extract' | 'prefill';
  tab_id?: number;
};

export type SearchByTextMessage = { type: 'search_by_text'; q: string; k?: number };
export type SearchContextMessage = {
  type: 'search_context';
  tab_id?: number;
  k?: number;
};

/** Draft — mark flow: scraper half finalized (P3); UI trigger lands in P7. */
export type MarkMessage = {
  type: 'mark';
  url: string;
  description: string;
  prefill_mode?: 'manual' | 'auto';
};
export type MarkingUpdateMessage = {
  type: 'marking_update';
  id: string;
  patch: Partial<{ description: string; prefill_mode: 'manual' | 'auto' }>;
};
export type MarkingDeleteMessage = { type: 'marking_delete'; id: string; cascade?: boolean };

/** Draft — browse CRUD finalized with UI (P7). */
export type GoalCreateMessage = { type: 'goal_create'; goal_description: string; time_period: number };
export type GoalUpdateMessage = { type: 'goal_update'; id: string; patch: Record<string, unknown> };
export type GoalDeleteMessage = { type: 'goal_delete'; id: string };
export type BookmarkCreateMessage = { type: 'bookmark_create'; bookmark: Record<string, unknown> };
export type BookmarkUpdateMessage = { type: 'bookmark_update'; id: string; patch: Record<string, unknown> };
export type BookmarkDeleteMessage = { type: 'bookmark_delete'; id: string };

/** Draft — timer surface messages finalized with UI + timer (P6/P7). */
export type AlarmAckMessage = { type: 'alarm_ack'; alarm_log_id: string };
export type AttributionAcceptMessage = {
  type: 'attribution_accept';
  alarm_log_id: string;
  marking_id: string;
};
export type DwellHeartbeatMessage = {
  type: 'dwell_heartbeat';
  alarm_log_id: string;
  marking_id: string;
};

export type ExportMessage = { type: 'export' };
export type ImportMessage = { type: 'import'; bundle: ExportBundle };

export type BadgeRefreshMessage = { type: 'badge_refresh' };

/** Fire-and-forget per orchestrator §1.5 (probe → tabs.create, P7). */
export type OpenCompanionMessage = { type: 'open_companion'; target: 'panel' };

/** SW → UI pushes (one-shot replies; push channel is an open item, §6). */
export type AlarmFiredPush = { type: 'alarm_fired'; focus_context: unknown };
export type ChangedPush = { type: 'changed'; entity: string };

/** Inbound union — everything the router can receive. */
export type ExtMessage =
  | SignalsMessage
  | RouteChangeMessage
  | ClickProbeMessage
  | FormsResultMessage
  | PrefillResultMessage
  | EchoMessage
  | DevScraperMessage
  | SearchByTextMessage
  | SearchContextMessage
  | MarkMessage
  | MarkingUpdateMessage
  | MarkingDeleteMessage
  | GoalCreateMessage
  | GoalUpdateMessage
  | GoalDeleteMessage
  | BookmarkCreateMessage
  | BookmarkUpdateMessage
  | BookmarkDeleteMessage
  | AlarmAckMessage
  | AttributionAcceptMessage
  | DwellHeartbeatMessage
  | ExportMessage
  | ImportMessage
  | BadgeRefreshMessage
  | OpenCompanionMessage;

export type ExtMessageType = ExtMessage['type'];
