/**
 * Route observer — scraper_decisions.md §1.5: hooks pushState/replaceState/
 * hashchange/popstate so SPA navigations re-extract PageSignals. Returns an
 * uninstall fn that restores the original History methods.
 */
export type RouteObserverHandle = () => void;

export function installRouteObserver(onRouteChange: () => void): RouteObserverHandle {
  const originalPush = history.pushState;
  const originalReplace = history.replaceState;

  history.pushState = function (
    this: History,
    ...args: Parameters<History['pushState']>
  ): void {
    originalPush.apply(this, args);
    onRouteChange();
  };

  history.replaceState = function (
    this: History,
    ...args: Parameters<History['replaceState']>
  ): void {
    originalReplace.apply(this, args);
    onRouteChange();
  };

  window.addEventListener('hashchange', onRouteChange);
  window.addEventListener('popstate', onRouteChange);

  return () => {
    history.pushState = originalPush;
    history.replaceState = originalReplace;
    window.removeEventListener('hashchange', onRouteChange);
    window.removeEventListener('popstate', onRouteChange);
  };
}
