import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PageSignals } from '../components/inference/signals';
import {
  installChromeMock,
  uninstallChromeMock,
  type ChromeMock,
} from '../test/chromeMock';
import {
  clearTabSignals,
  getTabSignals,
  listCachedTabIds,
  setTabSignals,
} from './sessionCache';

function signals(url: string): PageSignals {
  return {
    url,
    hostname: new URL(url).hostname,
    path_segments: [],
    title: 't',
    meta_description: 'd',
    text_excerpt: 'x',
  };
}

let mock: ChromeMock;

beforeEach(() => {
  mock = installChromeMock();
});

afterEach(() => {
  uninstallChromeMock();
  void mock;
});

describe('session cache (signals per tabId)', () => {
  it('set → get round-trips per tab', async () => {
    await setTabSignals(1, signals('https://a.test/'));
    await setTabSignals(2, signals('https://b.test/'));

    expect((await getTabSignals(1))?.url).toBe('https://a.test/');
    expect((await getTabSignals(2))?.url).toBe('https://b.test/');
  });

  it('clear removes only the given tab', async () => {
    await setTabSignals(1, signals('https://a.test/'));
    await setTabSignals(2, signals('https://b.test/'));

    await clearTabSignals(1);
    expect(await getTabSignals(1)).toBeUndefined();
    expect((await getTabSignals(2))?.url).toBe('https://b.test/');
  });

  it('clearing an uncached tab is a no-op', async () => {
    await expect(clearTabSignals(99)).resolves.toBeUndefined();
  });

  it('get on a cold tab returns undefined', async () => {
    expect(await getTabSignals(42)).toBeUndefined();
  });

  it('listCachedTabIds reports cached tabs only', async () => {
    await setTabSignals(10, signals('https://a.test/'));
    await setTabSignals(11, signals('https://b.test/'));
    expect((await listCachedTabIds()).sort()).toEqual([10, 11]);
    await clearTabSignals(10);
    expect(await listCachedTabIds()).toEqual([11]);
  });

  it('stores raw PageSignals objects (structured-clone safe)', async () => {
    const s = signals('https://a.test/x');
    await setTabSignals(3, s);
    const stored = mock.session.get('page_signals:3');
    expect(stored).toEqual(s);
  });
});
