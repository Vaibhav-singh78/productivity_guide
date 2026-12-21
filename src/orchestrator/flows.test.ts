import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { form_detail, Marking } from '../classes';
import {
  noteCommit,
  resetNavigationEvidence,
} from '../components/scraper/navigationEvidence';
import { formDetailRepo, markingRepo, resetDB } from '../components/storage';
import {
  installChromeMock,
  uninstallChromeMock,
  type ChromeMock,
} from '../test/chromeMock';
import {
  autoPrefillTab,
  markFlow,
  requestForms,
  requestPrefill,
  resetFlowState,
} from './flows';
import { registerOnMessage, registerRoutes } from './lifecycle';
import { Router } from './router';
import { setTabSignals } from './sessionCache';

let mock: ChromeMock;
let router: Router;

const sender = (tabId?: number) =>
  ({ tab: tabId === undefined ? undefined : { id: tabId } }) as chrome.runtime.MessageSender;

const signalsFor = (url: string) => ({
  url,
  hostname: 'site.test',
  path_segments: [],
  title: 't',
  meta_description: 'd',
  text_excerpt: 'e',
});

function mkMarking(url: string, mode: 'manual' | 'auto' = 'auto'): Marking {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    url,
    description: 'a marking',
    embedding: new Float32Array(384),
    embedding_version: null,
    created_at: new Date().toISOString(),
    completion: null,
    prefill_mode: mode,
    parameters: [],
  };
}

function mkForm(markingId: string, overrides: Partial<form_detail> = {}): form_detail {
  return {
    id: `f-${Math.random().toString(36).slice(2)}`,
    marking_id: markingId,
    label: 'Email address',
    value: 'a@b.test',
    data_type: 'email',
    DOM_path: '#email',
    ...overrides,
  };
}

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
  resetNavigationEvidence();
  router = new Router({ rpcTimeoutMs: 1_000, pendingTimeoutMs: 2_000 });
  registerRoutes(router);
  registerOnMessage(router);
});

afterEach(async () => {
  uninstallChromeMock();
  await resetDB();
});

describe('form extraction exchange (P3)', () => {
  it('requestForms resolves when forms_result arrives', async () => {
    const pending = requestForms(router, 5);
    expect(mock.tabMessages).toHaveLength(1);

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

    await expect(pending).resolves.toEqual({
      ok: true,
      data: {
        fields: [{ label: 'Email', DOM_path: '#email', data_type: 'email', value: 'x' }],
      },
    });
    expect(router.pendingCount()).toBe(0);
  });

  it('requestForms fails fast when the tab has no content script', async () => {
    mock.failTabs.add(9);
    const env = await requestForms(router, 9);
    expect(env.ok).toBe(false);
    if (!env.ok) {
      expect(env.error.code).toBe('handler_error');
      expect(env.error.message).toContain('no content script');
    }
    expect(router.pendingCount()).toBe(0);
  });

  it('requestPrefill resolves when prefill_result arrives', async () => {
    const pending = requestPrefill(router, 3, [mkForm('m1')]);
    expect(mock.tabMessages).toHaveLength(1);

    const sent = mock.tabMessages[0]!.message as { type: string; request_id: string };
    expect(sent.type).toBe('prefill');

    await mock.sendMessage(
      { type: 'prefill_result', request_id: sent.request_id, filled: 1, skipped: 2 },
      { tab: { id: 3 } },
    );

    await expect(pending).resolves.toEqual({
      ok: true,
      data: { filled: 1, skipped: 2 },
    });
  });
});

describe('auto-prefill flow (orchestrator §4.4)', () => {
  const url = 'https://site.test/form';

  it('fills only for markings in auto mode and dedups the double trigger', async () => {
    const marking = mkMarking(url, 'auto');
    await markingRepo.create(marking);
    await formDetailRepo.create(mkForm(marking.id));
    await setTabSignals(7, signalsFor(url));

    const autoPromise = autoPrefillTab(router, 7);
    await until(() => mock.tabMessages.length === 1);
    expect(mock.tabMessages).toHaveLength(1);

    const sent = mock.tabMessages[0]!.message as { type: string; request_id: string; fields: form_detail[] };
    expect(sent.type).toBe('prefill');
    expect(sent.fields).toHaveLength(1);

    await mock.sendMessage(
      { type: 'prefill_result', request_id: sent.request_id, filled: 1, skipped: 0 },
      { tab: { id: 7 } },
    );
    await autoPromise;

    // second trigger (signals + onUpdated double fire) is deduped
    await autoPrefillTab(router, 7);
    expect(mock.tabMessages).toHaveLength(1);
  });

  it('skips manual-mode markings, missing markings, and empty form sets', async () => {
    const manual = mkMarking('https://site.test/manual', 'manual');
    await markingRepo.create(manual);
    await formDetailRepo.create(mkForm(manual.id));
    await setTabSignals(8, signalsFor('https://site.test/manual'));

    await autoPrefillTab(router, 8);
    expect(mock.tabMessages).toHaveLength(0);

    await setTabSignals(8, signalsFor('https://site.test/unmarked'));
    await autoPrefillTab(router, 8);
    expect(mock.tabMessages).toHaveLength(0);

    const empty = mkMarking('https://site.test/empty', 'auto');
    await markingRepo.create(empty);
    await setTabSignals(8, signalsFor('https://site.test/empty'));
    await autoPrefillTab(router, 8);
    expect(mock.tabMessages).toHaveLength(0);
  });
});

describe('mark flow, scraper half (orchestrator §4.1)', () => {
  it('captures forms at mark time and stores marking + form_details', async () => {
    const pending = markFlow(
      router,
      { type: 'mark', url: 'https://site.test/form', description: 'fill this' },
      sender(5),
    );
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { type: string; request_id: string };
    expect(sent.type).toBe('extract_forms');

    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: sent.request_id,
        fields: [
          { label: 'Email address', DOM_path: '#email', data_type: 'email', value: 'a@b.test' },
        ],
      },
      { tab: { id: 5 } },
    );

    const result = await pending;
    expect(result.captured).toBe(1);

    const markings = await markingRepo.getAll();
    expect(markings).toHaveLength(1);
    expect(markings[0]).toMatchObject({
      id: result.id,
      url: 'https://site.test/form',
      description: 'fill this',
      prefill_mode: 'manual',
      embedding_version: null,
    });

    const forms = await formDetailRepo.getByMarkingId(result.id);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({
      marking_id: result.id,
      label: 'Email address',
      value: 'a@b.test',
      DOM_path: '#email',
    });
  });

  it('never blocks the save when extraction fails (no content script)', async () => {
    mock.failTabs.add(5);
    const result = await markFlow(
      router,
      { type: 'mark', url: 'https://site.test/form', description: 'no tab' },
      sender(5),
    );

    expect(result.captured).toBe(0);
    expect(await markingRepo.getAll()).toHaveLength(1);
    expect(await formDetailRepo.getByMarkingId(result.id)).toHaveLength(0);
  });

  it('honors prefill_mode from the message (default manual)', async () => {
    mock.failTabs.add(5);
    const result = await markFlow(
      router,
      { type: 'mark', url: 'https://site.test/auto', description: 'd', prefill_mode: 'auto' },
      sender(5),
    );
    const marking = await markingRepo.getById(result.id);
    expect(marking?.prefill_mode).toBe('auto');
  });

  it('re-marks upsert: same id, one row, row + forms updated', async () => {
    const url = 'https://site.test/remar';

    const first = markFlow(
      router,
      { type: 'mark', url, description: 'v1' },
      sender(5),
    );
    await until(() => mock.tabMessages.length === 1);
    const firstSent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: firstSent.request_id,
        fields: [{ label: 'Old', DOM_path: '#old', data_type: 'text', value: 'old' }],
      },
      { tab: { id: 5 } },
    );
    const r1 = await first;
    expect(r1.captured).toBe(1);

    const second = markFlow(
      router,
      { type: 'mark', url, description: 'v2', prefill_mode: 'auto' },
      sender(5),
    );
    await until(() => mock.tabMessages.length === 2);
    const secondSent = mock.tabMessages[1]!.message as { request_id: string };
    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: secondSent.request_id,
        fields: [
          { label: 'New A', DOM_path: '#a', data_type: 'email', value: 'new@a.test' },
          { label: 'New B', DOM_path: '#b', data_type: 'tel', value: '555' },
        ],
      },
      { tab: { id: 5 } },
    );
    const r2 = await second;

    expect(r2.id).toBe(r1.id);
    expect(r2.captured).toBe(2);
    expect(await markingRepo.getAll()).toHaveLength(1);
    const row = await markingRepo.getById(r1.id);
    expect(row).toMatchObject({ description: 'v2', prefill_mode: 'auto' });
    const forms = await formDetailRepo.getByMarkingId(r1.id);
    expect(forms.map((f) => f.label).sort()).toEqual(['New A', 'New B']);
  });

  it('a failed re-mark keeps the stored forms (never destroys)', async () => {
    const existing = {
      id: 'm-keep',
      url: 'https://site.test/keep',
      description: 'v1',
      embedding: new Float32Array(384),
      embedding_version: null,
      created_at: new Date().toISOString(),
      completion: null,
      prefill_mode: 'auto' as const,
      parameters: [],
    };
    await markingRepo.create(existing);
    await formDetailRepo.create(mkForm('m-keep'));
    mock.failTabs.add(5);

    const result = await markFlow(
      router,
      { type: 'mark', url: existing.url, description: 'v2' },
      sender(5),
    );

    expect(result.id).toBe('m-keep');
    expect(result.captured).toBe(0);
    expect(await markingRepo.getAll()).toHaveLength(1);
    expect(await formDetailRepo.getByMarkingId('m-keep')).toHaveLength(1);
    const row = await markingRepo.getById('m-keep');
    expect(row?.description).toBe('v2');
  });
});

describe('dev_scraper driver (P3 acceptance)', () => {
  it('extract action round-trips captured fields', async () => {
    const dispatch = router.dispatch(
      { type: 'dev_scraper', action: 'extract' },
      sender(4),
    );
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      {
        type: 'forms_result',
        request_id: sent.request_id,
        fields: [{ label: 'L', DOM_path: '#l', data_type: 'text', value: 'v' }],
      },
      { tab: { id: 4 } },
    );

    await expect(dispatch).resolves.toEqual({
      ok: true,
      data: { fields: [{ label: 'L', DOM_path: '#l', data_type: 'text', value: 'v' }] },
    });
  });

  it('prefill action loads the marking for the cached url', async () => {
    const url = 'https://site.test/dev';
    const marking = mkMarking(url, 'manual');
    await markingRepo.create(marking);
    await formDetailRepo.create(mkForm(marking.id));
    await setTabSignals(4, signalsFor(url));

    const dispatch = router.dispatch(
      { type: 'dev_scraper', action: 'prefill' },
      sender(4),
    );
    await until(() => mock.tabMessages.length === 1);

    const sent = mock.tabMessages[0]!.message as { request_id: string };
    await mock.sendMessage(
      { type: 'prefill_result', request_id: sent.request_id, filled: 1, skipped: 0 },
      { tab: { id: 4 } },
    );

    await expect(dispatch).resolves.toEqual({
      ok: true,
      data: { filled: 1, skipped: 0 },
    });
  });

  it('errors (never hangs) when no marking exists', async () => {
    await setTabSignals(4, signalsFor('https://site.test/none'));
    const env = await router.dispatch(
      { type: 'dev_scraper', action: 'prefill' },
      sender(4),
    );
    expect(env?.ok).toBe(false);
    if (env && !env.ok) expect(env.error.code).toBe('handler_error');
  });
});

describe('click_probe → navigation evidence wiring (orchestrator §4.5)', () => {
  it('pairs a click_probe with the next commit for the tab', async () => {
    await setTabSignals(6, signalsFor('https://mark.test/page'));
    await router.dispatch(
      {
        type: 'click_probe',
        target_url: 'https://target.test/',
        ts: new Date().toISOString(),
      },
      sender(6),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));

    const evidence = noteCommit({
      tabId: 6,
      url: 'https://target.test/',
      transition_type: 'link',
    });

    expect(evidence.from_marking).toBe(true);
    expect(evidence.source_url).toBe('https://mark.test/page');
    expect(evidence.click_target).toBe('https://target.test/');
  });

  it('a commit without a click is not from_marking', () => {
    const evidence = noteCommit({
      tabId: 2,
      url: 'https://auto.test/',
      transition_type: 'auto_topframe',
      transition_qualifiers: ['server_redirect'],
    });
    expect(evidence.from_marking).toBe(false);
    expect(evidence.source_url).toBeNull();
    expect(evidence.click_target).toBeNull();
    expect(evidence.transition_qualifiers).toEqual(['server_redirect']);
  });
});
