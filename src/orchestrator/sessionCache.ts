/**
 * Session cache — orchestrator §1.6: PageSignals per tabId in
 * chrome.storage.session. Content scripts never touch storage (they message
 * the SW, which writes here). Cleared on tab close; session storage itself
 * clears on browser restart.
 */
import type { PageSignals } from '../components/inference/signals';

const keyFor = (tabId: number): string => `page_signals:${tabId}`;

export async function setTabSignals(
  tabId: number,
  signals: PageSignals,
): Promise<void> {
  await chrome.storage.session.set({ [keyFor(tabId)]: signals });
}

export async function getTabSignals(
  tabId: number,
): Promise<PageSignals | undefined> {
  const key = keyFor(tabId);
  const wrapped = await chrome.storage.session.get(key);
  return wrapped[key] as PageSignals | undefined;
}

export async function clearTabSignals(tabId: number): Promise<void> {
  await chrome.storage.session.remove(keyFor(tabId));
}

/** Tab ids currently cached — diagnostics/tests. */
export async function listCachedTabIds(): Promise<number[]> {
  const all = await chrome.storage.session.get(null);
  return Object.keys(all)
    .filter((key) => key.startsWith('page_signals:'))
    .map((key) => Number(key.slice('page_signals:'.length)))
    .filter((id) => Number.isInteger(id));
}
