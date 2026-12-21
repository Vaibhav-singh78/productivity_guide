import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getMeta, resetDB } from '../components/storage';
import {
  installChromeMock,
  uninstallChromeMock,
  type ChromeMock,
} from '../test/chromeMock';
import { bootstrap, Router } from './index';
import { getTabSignals, setTabSignals } from './sessionCache';

let mock: ChromeMock;

beforeEach(async () => {
  mock = installChromeMock();
  await resetDB();
});

afterEach(async () => {
  uninstallChromeMock();
  await resetDB();
  void mock;
});

const sender = (tabId?: number) =>
  ({ tab: tabId === undefined ? undefined : { id: tabId } }) as chrome.runtime.MessageSender;

describe('bootstrap (P2 acceptance)', () => {
  it('boots clean: storage opens, chrome events wired, onMessage registered last', async () => {
    await bootstrap();

    // storage opened + migrated
    expect((await getMeta()).schema_version).toBe(1);

    // chrome events from §1.8 are subscribed
    expect(mock.registrationOrder).toContain('alarms.onAlarm');
    expect(mock.registrationOrder).toContain('tabs.onRemoved');
    expect(mock.registrationOrder).toContain('webNavigation.onCommitted');

    // onMessage registered LAST — nothing can arrive against half-built state
    expect(mock.registrationOrder.at(-1)).toBe('runtime.onMessage');
  });

  it('echo-RPC round-trips through the real onMessage listener', async () => {
    await bootstrap();
    const response = await mock.sendMessage(
      { type: 'echo', payload: { hello: 'world' } },
      { tab: { id: 4 } },
    );
    expect(response).toEqual({ ok: true, data: { hello: 'world' } });
  });

  it('unknown type returns { ok: false } through the listener', async () => {
    await bootstrap();
    const response = await mock.sendMessage({ type: 'nope' }, { tab: { id: 1 } });
    expect(response).toMatchObject({ ok: false, error: { code: 'unknown_type' } });
  });

  it('signals message writes the session cache for its tab; route_change refreshes it', async () => {
    await bootstrap();
    const mk = (url: string) => ({
      url,
      hostname: 'x.test',
      path_segments: [],
      title: 't',
      meta_description: 'd',
      text_excerpt: 'e',
    });

    await mock.sendMessage({ type: 'signals', signals: mk('https://x.test/a') }, sender(8));
    expect((await getTabSignals(8))?.url).toBe('https://x.test/a');

    await mock.sendMessage({ type: 'route_change', signals: mk('https://x.test/b') }, sender(8));
    expect((await getTabSignals(8))?.url).toBe('https://x.test/b');
  });

  it('signals from different tabs stay isolated', async () => {
    await bootstrap();
    const mk = (url: string) => ({
      url,
      hostname: 'x.test',
      path_segments: [],
      title: 't',
      meta_description: 'd',
      text_excerpt: 'e',
    });
    await mock.sendMessage({ type: 'signals', signals: mk('https://a.test/') }, sender(1));
    await mock.sendMessage({ type: 'signals', signals: mk('https://b.test/') }, sender(2));
    expect((await getTabSignals(1))?.url).toBe('https://a.test/');
    expect((await getTabSignals(2))?.url).toBe('https://b.test/');
  });

  it('tabs.onRemoved clears that tab’s signals (wired real)', async () => {
    await bootstrap();
    await setTabSignals(5, {
      url: 'https://x.test/',
      hostname: 'x.test',
      path_segments: [],
      title: 't',
      meta_description: 'd',
      text_excerpt: 'e',
    });
    expect(await getTabSignals(5)).toBeDefined();

    mock.events.onRemoved.emit(5);
    // handler is fire-and-forget async — allow the microtask queue to drain
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await getTabSignals(5)).toBeUndefined();
  });

  it('chrome events dispatch to injected handlers (§1.8 wiring)', async () => {
    const seen: string[] = [];
    await bootstrap({
      chromeHandlers: {
        onAlarm: (alarm) => seen.push(`alarm:${alarm.name}`),
        onCommitted: (details) => seen.push(`nav:${details.url}`),
        onFocusChanged: (windowId) => seen.push(`focus:${windowId}`),
      },
    });

    mock.events.alarms.emit({ name: 'a1', scheduledTime: 1 });
    mock.events.onCommitted.emit({ url: 'https://t.test/', tabId: 1 });
    mock.events.onFocusChanged.emit(2);

    expect(seen).toEqual(['alarm:a1', 'nav:https://t.test/', 'focus:2']);
  });

  it('failure isolation: a throwing component init does not stop bootstrap', async () => {
    await bootstrap({
      components: {
        initSearch: () => {
          throw new Error('index broke');
        },
        initInference: () => Promise.reject(new Error('model host down')),
        reconcileTimer: () => {
          throw new Error('alarms unavailable');
        },
      },
    });
    // onMessage still registered → surfaces never hang
    expect(mock.registrationOrder.at(-1)).toBe('runtime.onMessage');
    const response = await mock.sendMessage({ type: 'echo' }, {});
    expect(response).toMatchObject({ ok: true });
  });

  it('export / import RPC round-trip through storage', async () => {
    await bootstrap();
    const exported = (await mock.sendMessage({ type: 'export' }, {})) as {
      ok: boolean;
      data: { stores: Record<string, unknown[]> };
    };
    expect(exported.ok).toBe(true);
    expect(exported.data.stores.markings).toEqual([]);

    const imported = await mock.sendMessage(
      { type: 'import', bundle: exported.data },
      {},
    );
    expect(imported).toEqual({ ok: true, data: { imported: true } });
  });
});

describe('router instance used by lifecycle', () => {
  it('bootstrap registers routes on the provided router instance', async () => {
    const local = new Router({ rpcTimeoutMs: 500 });
    await bootstrap({ router: local });
    const env = await local.dispatch({ type: 'echo', payload: 1 }, sender(1));
    expect(env).toEqual({ ok: true, data: 1 });
  });
});
