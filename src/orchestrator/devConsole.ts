/**
 * SW-console dev hook — orchestrator §3 dev affordances (companion to the
 * `dev_scraper` RPC). Assigned to `globalThis.__pg` in sw.ts: reachable only
 * from the service worker's own DevTools console — pages and content scripts
 * cannot touch this global. Commands sent from the SW console can't
 * `runtime.sendMessage` to the SW itself (a sender never receives its own
 * message), so these call the flows directly instead.
 */
import { devScraper, markFlow, type MarkResult } from './flows';
import type { PageSignals } from '../components/inference/signals';
import type { MarkMessage } from './protocol';
import { router } from './router';
import { getTabSignals, listCachedTabIds } from './sessionCache';

const NO_SENDER = {} as chrome.runtime.MessageSender;

type TabScoped = { tab_id?: number };

/** Spike A corpus entry (inference_decisions §6): what was marked + the exact
 * signals the embedder would have consumed at mark time. */
export type GoldEntry = {
  id: string;
  url: string;
  description: string;
  signals: PageSignals | null;
};

const GOLD_KEY = 'gold_set';

async function stashGold(entry: GoldEntry): Promise<void> {
  const data = await chrome.storage.session.get(GOLD_KEY);
  const existing = data[GOLD_KEY] as GoldEntry[] | undefined;
  await chrome.storage.session.set({ [GOLD_KEY]: [...(existing ?? []), entry] });
}

async function activeTabId(): Promise<number | undefined> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.id;
  } catch {
    return undefined;
  }
}

async function resolveTabId(tabId?: number): Promise<number> {
  const resolved = tabId ?? (await activeTabId());
  if (resolved === undefined) throw new Error('no target tab — pass tab_id');
  return resolved;
}

export const devConsole = {
  /** Capture at mark (orchestrator §4.1); url defaults to the tab's cached
   * signals. Successful marks are stashed for `gold()` (Spike A collection). */
  async mark(msg: {
    description: string;
    url?: string;
    prefill_mode?: 'manual' | 'auto';
    tab_id?: number;
  }): Promise<MarkResult> {
    const tabId = await resolveTabId(msg.tab_id);
    const signals = (await getTabSignals(tabId)) ?? null;
    const url = msg.url ?? signals?.url;
    if (!url) throw new Error('no url given and no cached signals for the tab');
    const markMsg: MarkMessage = {
      type: 'mark',
      url,
      description: msg.description,
      ...(msg.prefill_mode ? { prefill_mode: msg.prefill_mode } : {}),
    };
    const result = await markFlow(router, markMsg, {
      tab: { id: tabId },
    } as chrome.runtime.MessageSender);
    await stashGold({ id: result.id, url, description: msg.description, signals });
    return result;
  },

  /** Tabs with cached PageSignals — gold-set collection helper. */
  async tabs(): Promise<{ tabId: number; url: string; title: string }[]> {
    const out: { tabId: number; url: string; title: string }[] = [];
    for (const tabId of await listCachedTabIds()) {
      const signals = await getTabSignals(tabId);
      if (signals) out.push({ tabId, url: signals.url, title: signals.title });
    }
    return out;
  },

  /** Entries stashed by `mark` this browser session (Spike A corpus). */
  async gold(): Promise<GoldEntry[]> {
    const data = await chrome.storage.session.get(GOLD_KEY);
    return (data[GOLD_KEY] as GoldEntry[] | undefined) ?? [];
  },

  /** Captured fields for a tab (dev_scraper extract). */
  async extract(msg: TabScoped = {}): Promise<{ fields: unknown[] } | undefined> {
    const tabId = await resolveTabId(msg.tab_id);
    return devScraper(
      router,
      { type: 'dev_scraper', action: 'extract', tab_id: tabId },
      NO_SENDER,
    ) as Promise<{ fields: unknown[] } | undefined>;
  },

  /** On-demand prefill for the tab's marked url (ignores prefill_mode). */
  async prefill(msg: TabScoped = {}): Promise<{ filled: number; skipped: number } | undefined> {
    const tabId = await resolveTabId(msg.tab_id);
    return devScraper(
      router,
      { type: 'dev_scraper', action: 'prefill', tab_id: tabId },
      NO_SENDER,
    ) as Promise<{ filled: number; skipped: number } | undefined>;
  },

  /** Cached PageSignals for a tab — diagnostics. */
  async signals(msg: TabScoped = {}) {
    const tabId = await resolveTabId(msg.tab_id);
    return getTabSignals(tabId);
  },
};
