import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formDetailRepo, markingRepo, resetDB } from '../components/storage';
import {
  installChromeMock,
  uninstallChromeMock,
  type ChromeMock,
} from '../test/chromeMock';
import { devConsole } from './devConsole';
import { resetFlowState } from './flows';
import { registerOnMessage, registerRoutes } from './lifecycle';
import { router } from './router';
import { setTabSignals } from './sessionCache';

let mock: ChromeMock;

const signalsFor = (url: string) => ({
  url,
  hostname: 'site.test',
  path_segments: [],
  title: 't',
  meta_description: 'd',
  text_excerpt: 'e',
});

async function until(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(async () => {
  mock = installChromeMock();
  await resetDB();
  resetFlowState();
  registerRoutes(router);
  registerOnMessage(router);
});

afterEach(async () => {
  uninstallChromeMock();
  await resetDB();
});

describe('SW-console dev hook (__pg, orchestrator §3)', () => {
  it('mark resolves url from cached signals and captures forms', async () => {
    const url = 'https://site.test/form';
    await setTabSignals(5, signalsFor(url));

    const pending = devConsole.mark({ description: 'fixture', prefill_mode: 'auto', tab_id: 5 });
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { type: string; request_id: string };
    expect(sent.type).toBe('extract_forms');

    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: sent.request_id,
        fields: [{ label: 'Email', DOM_path: '#email', data_type: 'email', value: 'x' }],
      },
      { tab: { id: 5 } },
    );

    const result = await pending;
    expect(result).toMatchObject({ captured: 1 });

    const markings = await markingRepo.getAll();
    expect(markings).toHaveLength(1);
    expect(markings[0]).toMatchObject({ url, prefill_mode: 'auto' });
    expect(await formDetailRepo.getByMarkingId(result.id)).toHaveLength(1);
  });

  it('extract round-trips the captured fields', async () => {
    await setTabSignals(5, signalsFor('https://site.test/form'));

    const pending = devConsole.extract({ tab_id: 5 });
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: sent.request_id,
        fields: [{ label: 'L', DOM_path: '#l', data_type: 'text', value: 'v' }],
      },
      { tab: { id: 5 } },
    );

    await expect(pending).resolves.toEqual({
      fields: [{ label: 'L', DOM_path: '#l', data_type: 'text', value: 'v' }],
    });
  });

  it('prefill loads the marking for the cached url', async () => {
    const url = 'https://site.test/prefilled';
    const marking = {
      id: 'm1',
      url,
      description: 'd',
      embedding: new Float32Array(384),
      embedding_version: null,
      created_at: new Date().toISOString(),
      completion: null,
      prefill_mode: 'manual' as const,
      parameters: [],
    };
    await markingRepo.create(marking);
    await formDetailRepo.create({
      id: 'f1',
      marking_id: 'm1',
      label: 'Email',
      value: 'a@b.test',
      data_type: 'email',
      DOM_path: '#email',
    });
    await setTabSignals(5, signalsFor(url));

    const pending = devConsole.prefill({ tab_id: 5 });
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      { type: 'prefill_result', request_id: sent.request_id, filled: 1, skipped: 0 },
      { tab: { id: 5 } },
    );

    await expect(pending).resolves.toEqual({ filled: 1, skipped: 0 });
  });

  it('rejects instead of hanging when there are no signals for a url-less mark', async () => {
    await expect(devConsole.mark({ description: 'no url', tab_id: 5 })).rejects.toThrow(
      'no cached signals',
    );
    expect(mock.tabMessages).toHaveLength(0);
  });

  it('signals returns the cached PageSignals for a tab', async () => {
    await setTabSignals(5, signalsFor('https://site.test/x'));
    await expect(devConsole.signals({ tab_id: 5 })).resolves.toMatchObject({
      url: 'https://site.test/x',
    });
  });

  it('tabs() lists every tab with cached signals', async () => {
    await setTabSignals(5, signalsFor('https://a.test/x'));
    await setTabSignals(6, signalsFor('https://b.test/y'));

    await expect(devConsole.tabs()).resolves.toEqual([
      { tabId: 5, url: 'https://a.test/x', title: 't' },
      { tabId: 6, url: 'https://b.test/y', title: 't' },
    ]);
  });

  it('mark stashes a gold entry (signals included) for gold()', async () => {
    const url = 'https://site.test/gold';
    await setTabSignals(5, signalsFor(url));

    const pending = devConsole.mark({ description: 'my label', tab_id: 5 });
    await until(() => mock.tabMessages.length === 1);
    const sent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: sent.request_id,
        fields: [{ label: 'L', DOM_path: '#l', data_type: 'text', value: 'v' }],
      },
      { tab: { id: 5 } },
    );
    const result = await pending;

    const gold = await devConsole.gold();
    expect(gold).toHaveLength(1);
    expect(gold[0]).toMatchObject({
      id: result.id,
      url,
      description: 'my label',
    });
    expect(gold[0]!.signals).toMatchObject({ url, title: 't' });
  });

  it('stashes only when the mark itself succeeds', async () => {
    await setTabSignals(5, signalsFor('https://site.test/noforms'));
    mock.failTabs.add(5);
    // extraction failure never blocks the save — the stash still happens
    const ok = await devConsole.mark({ description: 'no forms', tab_id: 5 });
    expect(ok.captured).toBe(0);
    expect(await devConsole.gold()).toHaveLength(1);

    // but a mark with no url/signals at all throws before stashing
    await expect(devConsole.mark({ description: 'x', tab_id: 9 })).rejects.toThrow(
      'no cached signals',
    );
    expect(await devConsole.gold()).toHaveLength(1);
  });
});
