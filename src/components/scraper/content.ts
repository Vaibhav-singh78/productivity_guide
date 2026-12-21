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

/** Dev page bridge (P3 acceptance, scraper_decisions §6) — localhost pages
 * only: the fixture drives mark/extract/prefill via window.postMessage so the
 * acceptance run needs no DevTools console. Real sites never pass the gate. */
const DEV_BRIDGE_HOSTS = new Set(['localhost', '127.0.0.1']);

type DevBridgeRequest = {
  source: 'pg-dev';
  id: number;
  action: 'mark' | 'extract' | 'prefill';
  description?: string;
  prefill_mode?: 'manual' | 'auto';
};

export function isDevBridgeHost(hostname: string): boolean {
  return DEV_BRIDGE_HOSTS.has(hostname);
}

async function answerDevBridge(data: DevBridgeRequest): Promise<void> {
  let result: unknown;
  try {
    if (data.action === 'mark') {
      result = await chrome.runtime.sendMessage({
        type: 'mark',
        url: location.href,
        description: data.description ?? 'manual mark',
        ...(data.prefill_mode ? { prefill_mode: data.prefill_mode } : {}),
      });
    } else if (data.action === 'extract' || data.action === 'prefill') {
      result = await chrome.runtime.sendMessage({ type: 'dev_scraper', action: data.action });
    } else {
      result = {
        ok: false,
        error: { code: 'bad_action', message: `unknown dev bridge action: ${String(data.action)}` },
      };
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const message = /context invalidated/i.test(raw)
      ? `${raw} — the extension was reloaded; press F5 to reload this page`
      : raw;
    result = {
      ok: false,
      error: {
        code: 'bridge_error',
        message,
        cause: err,
      },
    };
  }
  window.postMessage({ source: 'pg-dev-reply', id: data.id, result }, '*');
}

function setupDevBridge(): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (event.origin !== location.origin) return;
    if (!isDevBridgeHost(location.hostname)) return;
    const data = event.data as DevBridgeRequest | null | undefined;
    if (!data || data.source !== 'pg-dev' || typeof data.id !== 'number') return;
    void answerDevBridge(data);
  };
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}

export function setupScraper(): ScraperHandle {
  post({ type: 'signals', signals: extractPageSignals() });

  const stopRouteObserver = installRouteObserver(() => {
    post({ type: 'route_change', signals: extractPageSignals() });
  });

  const stopClickProbe = installClickProbe((target_url, ts) => {
    post({ type: 'click_probe', target_url, ts });
  });

  const stopDevBridge = setupDevBridge();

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
    stopDevBridge();
    chrome.runtime.onMessage.removeListener(onMessage);
  };
}
