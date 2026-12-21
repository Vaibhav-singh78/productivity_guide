/**
 * Scraper content-script wiring — scraper_decisions.md §1.12/§5: single
 * bundle combining signals extractor, route observer, mark-time form scan,
 * prefill applier, and click probe. Replies to SW `extract_forms`/`prefill`
 * via follow-up messages (`forms_result`/`prefill_result`, orchestrator §1.5).
 */
import type { form_detail } from '../../classes';
import { installClickProbe } from './clickProbe';
import { applyPrefill } from './prefill';
import { installRouteObserver } from './routeObserver';
import { scanForms } from './forms';
import { extractPageSignals } from './signals';

function post(message: unknown): void {
  const send = (): Promise<boolean> => {
    try {
      const result = chrome.runtime.sendMessage(message);
      if (!result || typeof result.then !== 'function') return Promise.resolve(true);
      return result.then(
        () => true,
        (err: unknown) => {
          const text = String(err instanceof Error ? err.message : err);
          // "port closed" = delivered with no reply (events never reply, §1.5);
          // "receiving end does not exist" = SW not listening yet → retry once
          return !/receiving end does not exist|could not establish connection/i.test(text);
        },
      );
    } catch {
      return Promise.resolve(false);
    }
  };
  void send().then((delivered) => {
    if (delivered) return;
    setTimeout(() => void send(), 500);
  });
}

export type ScraperHandle = () => void;

export function setupScraper(): ScraperHandle {
  post({ type: 'signals', signals: extractPageSignals() });

  const stopRouteObserver = installRouteObserver(() => {
    post({ type: 'route_change', signals: extractPageSignals() });
  });

  const stopClickProbe = installClickProbe((target_url, ts) => {
    post({ type: 'click_probe', target_url, ts });
  });

  const onMessage = (message: unknown): void => {
    if (!message || typeof message !== 'object') return;
    const msg = message as { type?: unknown; request_id?: unknown; fields?: unknown };

    if (msg.type === 'extract_forms' && typeof msg.request_id === 'string') {
      post({ type: 'forms_result', request_id: msg.request_id, fields: scanForms(document) });
      return;
    }

    if (msg.type === 'prefill' && typeof msg.request_id === 'string' && Array.isArray(msg.fields)) {
      const result = applyPrefill(document, msg.fields as form_detail[]);
      post({ type: 'prefill_result', request_id: msg.request_id, ...result });
    }
  };

  chrome.runtime.onMessage.addListener(onMessage);

  return () => {
    stopRouteObserver();
    stopClickProbe();
    chrome.runtime.onMessage.removeListener(onMessage);
  };
}
