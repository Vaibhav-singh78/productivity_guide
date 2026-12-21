/**
 * Sequenced flows — orchestrator_decisions.md §4: the orchestrator's real
 * job, calling components in order. Scraper half of the mark flow, form
 * extraction/prefill exchanges (pending table), and auto-prefill land here
 * for P3; inference + UI steps join as P4/P7 build out.
 */
import type { form_detail, Marking } from '../classes';
import { sendExtractForms, sendPrefill } from '../components/scraper/sw';
import { formDetailRepo, markingRepo } from '../components/storage';
import {
  errEnvelope,
  newRequestId,
  type CapturedField,
  type DevScraperMessage,
  type Envelope,
  type MarkMessage,
} from './protocol';
import type { Router } from './router';
import { getTabSignals } from './sessionCache';

const REPLY_TIMEOUT_MS = 10_000;
const PREFILL_DEDUP_MS = 3_000;

const recentPrefills = new Map<number, { url: string; at: number }>();

async function exchange(
  target: Router,
  tabId: number,
  send: (requestId: string) => Promise<void>,
): Promise<Envelope> {
  const requestId = newRequestId();
  const pending = target.createPending(requestId, {
    tabId,
    timeoutMs: REPLY_TIMEOUT_MS,
  });
  try {
    await send(requestId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    target.resolvePending(requestId, errEnvelope('handler_error', message), tabId);
  }
  return pending;
}

/** SW → tab `extract_forms`, reply resolves via `forms_result` (§1.5). */
export function requestForms(target: Router, tabId: number): Promise<Envelope> {
  return exchange(target, tabId, (requestId) => sendExtractForms(tabId, requestId));
}

/** SW → tab `prefill`, reply resolves via `prefill_result` (§1.5). */
export function requestPrefill(
  target: Router,
  tabId: number,
  fields: form_detail[],
): Promise<Envelope> {
  return exchange(target, tabId, (requestId) => sendPrefill(tabId, requestId, fields));
}

/** Auto-prefill flow (§4.4): url → marking (`auto` mode) → form_details → tab.
 *  Never throws; dedups the signals + onUpdated(complete) double trigger. */
export async function autoPrefillTab(
  target: Router,
  tabId: number,
  url?: string,
): Promise<void> {
  try {
    const pageUrl = url ?? (await getTabSignals(tabId))?.url;
    if (!pageUrl) return;

    const recent = recentPrefills.get(tabId);
    if (recent && recent.url === pageUrl && Date.now() - recent.at < PREFILL_DEDUP_MS) {
      return;
    }

    const marking = await markingRepo.getByUrl(pageUrl);
    if (!marking || marking.prefill_mode !== 'auto') return;
    const fields = await formDetailRepo.getByMarkingId(marking.id);
    if (fields.length === 0) return;

    recentPrefills.set(tabId, { url: pageUrl, at: Date.now() });
    const env = await requestPrefill(target, tabId, fields);
    if (!env.ok) console.warn('[scraper] auto-prefill failed', env.error);
  } catch (err) {
    console.error('[scraper] auto-prefill error', err);
  }
}

export function clearAutoPrefillGuard(tabId: number): void {
  recentPrefills.delete(tabId);
}

/** Test isolation — drop the auto-prefill dedup guard. */
export function resetFlowState(): void {
  recentPrefills.clear();
}

async function activeTabId(): Promise<number | undefined> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id;
  } catch {
    return undefined;
  }
}

export type MarkResult = { id: string; captured: number };

/** Mark flow, scraper half (§4.1): extract at mark time → upsert marking +
 * form_details in one transaction (re-mark of the same url updates the
 * existing row; forms are replaced only when extraction succeeded — a failed
 * extraction never destroys stored forms). Extraction failure never blocks
 * the save; `embedding_version: null` keeps the row pending until inference
 * (P4). */
export async function markFlow(
  target: Router,
  msg: MarkMessage,
  sender: chrome.runtime.MessageSender,
): Promise<MarkResult> {
  const tabId = sender.tab?.id ?? (await activeTabId());
  let captured: CapturedField[] = [];
  let extractionOk = false;

  if (tabId !== undefined) {
    const env = await requestForms(target, tabId);
    if (env.ok) {
      const data = env.data as { fields?: CapturedField[] } | null;
      captured = data?.fields ?? [];
      extractionOk = true;
    } else {
      console.warn('[scraper] form extraction failed — saving without forms', env.error);
    }
  }

  const marking: Marking = {
    id: crypto.randomUUID(),
    url: msg.url,
    description: msg.description,
    embedding: new Float32Array(384),
    embedding_version: null,
    created_at: new Date().toISOString(),
    completion: null,
    prefill_mode: msg.prefill_mode ?? 'manual',
    parameters: [],
  };
  const forms: form_detail[] = captured.map((field) => ({
    id: crypto.randomUUID(),
    marking_id: marking.id,
    label: field.label,
    value: field.value,
    data_type: field.data_type,
    DOM_path: field.DOM_path,
  }));

  let stored: Marking;
  try {
    stored = await markingRepo.upsertWithForms(marking, forms, {
      replaceForms: extractionOk,
    });
  } catch (err) {
    console.error('[scraper] mark upsert failed', err);
    throw err;
  }
  return { id: stored.id, captured: forms.length };
}

/** Dev/diagnostic driver for the P3 acceptance run (echo precedent). */
export async function devScraper(
  target: Router,
  msg: DevScraperMessage,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const tabId = msg.tab_id ?? sender.tab?.id ?? (await activeTabId());
  if (tabId === undefined) throw new Error('no target tab');

  if (msg.action === 'extract') {
    const env = await requestForms(target, tabId);
    if (!env.ok) throw new Error(env.error.message);
    return env.data;
  }

  const url = (await getTabSignals(tabId))?.url;
  if (!url) throw new Error(`no cached signals for tab ${tabId}`);
  const marking = await markingRepo.getByUrl(url);
  if (!marking) throw new Error(`no marking for ${url}`);
  const fields = await formDetailRepo.getByMarkingId(marking.id);

  const env = await requestPrefill(target, tabId, fields);
  if (!env.ok) throw new Error(env.error.message);
  return env.data;
}
