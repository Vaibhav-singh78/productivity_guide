/**
 * Navigation evidence — scraper_decisions.md §1.11: pairs SW
 * `webNavigation.onCommitted` transitions with content-script `click_probe`
 * reports so the timer can distinguish `auto_only` redirects from
 * `from_marking` initiations (orchestrator §4 flow 5). Ephemeral, SW-memory
 * only — the timer subscribes via onNavigationEvidence (P6).
 */

export type NavigationEvidence = {
  tabId: number;
  url: string;
  transition_type: string;
  transition_qualifiers: string[];
  /** Anchor href the initiating click pointed at; null without a fresh click. */
  click_target: string | null;
  /** Page the initiating click happened on; null without a fresh click. */
  source_url: string | null;
  from_marking: boolean;
  ts: string;
};

export type CommitDetails = {
  tabId: number;
  url: string;
  transition_type: string;
  transition_qualifiers?: string[];
};

type PendingClick = { target_url: string; source_url: string | null; at: number };

const CLICK_WINDOW_MS = 10_000;

const pendingClicks = new Map<number, PendingClick>();
const listeners = new Set<(evidence: NavigationEvidence) => void>();

export function noteClickProbe(
  tabId: number,
  target_url: string,
  source_url: string | null,
): void {
  pendingClicks.set(tabId, { target_url, source_url, at: Date.now() });
}

/** Consume the tab's pending click (if fresh) and publish the evidence. */
export function noteCommit(details: CommitDetails): NavigationEvidence {
  const click = pendingClicks.get(details.tabId);
  const paired =
    click !== undefined && Date.now() - click.at <= CLICK_WINDOW_MS ? click : null;
  if (click) pendingClicks.delete(details.tabId);

  const evidence: NavigationEvidence = {
    tabId: details.tabId,
    url: details.url,
    transition_type: details.transition_type,
    transition_qualifiers: details.transition_qualifiers ?? [],
    click_target: paired?.target_url ?? null,
    source_url: paired?.source_url ?? null,
    from_marking: paired !== null,
    ts: new Date().toISOString(),
  };

  for (const listener of [...listeners]) {
    try {
      listener(evidence);
    } catch (err) {
      console.error('[scraper] navigation evidence listener failed', err);
    }
  }
  return evidence;
}

export function onNavigationEvidence(
  listener: (evidence: NavigationEvidence) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test isolation — drop pending clicks and listeners. */
export function resetNavigationEvidence(): void {
  pendingClicks.clear();
  listeners.clear();
}
