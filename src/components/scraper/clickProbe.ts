/**
 * Click probe — scraper_decisions.md §1.11: reports in-page navigation
 * initiations (anchor clicks) as `click_probe` evidence for the timer's
 * `from_marking` redirection mode. Top frame only (§1.3).
 */
export type ClickProbeHandle = () => void;

export function installClickProbe(
  report: (targetUrl: string, ts: string) => void,
): ClickProbeHandle {
  const onClick = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const href = anchor.href;
    if (!href || href.startsWith('javascript:')) return;
    report(href, new Date().toISOString());
  };

  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}
