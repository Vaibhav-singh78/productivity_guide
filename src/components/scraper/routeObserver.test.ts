// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { installRouteObserver } from './routeObserver';

let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
});

describe('installRouteObserver (scraper §1.5)', () => {
  it('reports pushState, replaceState, hashchange and popstate', () => {
    let calls = 0;
    uninstall = installRouteObserver(() => {
      calls += 1;
    });

    history.pushState({}, '', '/route-1');
    expect(calls).toBe(1);
    expect(window.location.pathname).toBe('/route-1');

    history.replaceState({}, '', '/route-2');
    expect(calls).toBe(2);

    window.dispatchEvent(new Event('hashchange'));
    expect(calls).toBe(3);

    window.dispatchEvent(new Event('popstate'));
    expect(calls).toBe(4);
  });

  it('restores the original History methods on uninstall', () => {
    const originalPush = history.pushState;
    const originalReplace = history.replaceState;
    let calls = 0;

    const stop = installRouteObserver(() => {
      calls += 1;
    });
    stop();

    expect(history.pushState).toBe(originalPush);
    expect(history.replaceState).toBe(originalReplace);

    history.pushState({}, '', '/after-uninstall');
    expect(calls).toBe(0);
  });

  it('stops reporting after uninstall', () => {
    let calls = 0;
    const stop = installRouteObserver(() => {
      calls += 1;
    });

    history.pushState({}, '', '/one');
    expect(calls).toBe(1);

    stop();
    window.dispatchEvent(new Event('popstate'));
    expect(calls).toBe(1);
  });
});
