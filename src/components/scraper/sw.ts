/**
 * Scraper SW-side messaging — thin adapters only (scraper decision 1):
 * outbound `extract_forms` / `prefill` to a tab's content script. The reply
 * arrives later as `forms_result` / `prefill_result` and is resolved by the
 * orchestrator's pending table (orchestrator §1.5). No storage, no scheduling.
 */
import type { form_detail } from '../../classes';
import type { ExtractFormsRequest, PrefillRequest } from '../../orchestrator/protocol';

async function sendToTab(tabId: number, message: ExtractFormsRequest | PrefillRequest): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (/receiving end does not exist|could not establish connection/i.test(text)) {
      throw new Error(`tab ${tabId} has no content script (${text})`, { cause: err });
    }
    // "port closed before response" is expected — the reply is the follow-up
    // forms_result/prefill_result message, not sendResponse
  }
}

export async function sendExtractForms(tabId: number, request_id: string): Promise<void> {
  await sendToTab(tabId, { type: 'extract_forms', request_id });
}

export async function sendPrefill(
  tabId: number,
  request_id: string,
  fields: form_detail[],
): Promise<void> {
  await sendToTab(tabId, { type: 'prefill', request_id, fields });
}
