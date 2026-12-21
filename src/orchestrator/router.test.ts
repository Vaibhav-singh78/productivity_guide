import { describe, expect, it } from 'vitest';
import { newRequestId } from './protocol';
import { Router } from './router';

const sender = (tabId?: number): chrome.runtime.MessageSender =>
  ({ tab: tabId === undefined ? undefined : { id: tabId } }) as chrome.runtime.MessageSender;

function testRouter(rpcTimeoutMs = 1_000): Router {
  const r = new Router({ rpcTimeoutMs, pendingTimeoutMs: 500 });
  r.register('echo', 'rpc', (msg) => msg.payload ?? null);
  r.register('search_by_text', 'rpc', () => {
    throw new Error('handler exploded');
  });
  r.register('goal_create', 'rpc', () => new Promise(() => undefined));
  r.register('signals', 'event', () => undefined);
  return r;
}

describe('router RPC', () => {
  it('echo-RPC round-trips through the envelope', async () => {
    const r = testRouter();
    const env = await r.dispatch({ type: 'echo', payload: { a: 1 } }, sender(7));
    expect(env).toEqual({ ok: true, data: { a: 1 } });
  });

  it('echo with no payload replies null', async () => {
    const r = testRouter();
    const env = await r.dispatch({ type: 'echo' }, sender());
    expect(env).toEqual({ ok: true, data: null });
  });

  it('unknown type returns { ok: false } — never a hang', async () => {
    const r = testRouter();
    const env = await r.dispatch({ type: 'definitely_not_real' }, sender(3));
    expect(env?.ok).toBe(false);
    if (env && !env.ok) expect(env.error.code).toBe('unknown_type');
  });

  it('invalid payload returns bad_payload', async () => {
    const r = testRouter();
    for (const bad of [null, 42, 'hi', {}, { type: 7 }]) {
      const env = await r.dispatch(bad, sender());
      expect(env?.ok).toBe(false);
      if (env && !env.ok) expect(env.error.code).toBe('bad_payload');
    }
  });

  it('handler exception becomes handler_error envelope', async () => {
    const r = testRouter();
    const env = await r.dispatch({ type: 'search_by_text', q: 'x' }, sender(1));
    expect(env?.ok).toBe(false);
    if (env && !env.ok) {
      expect(env.error.code).toBe('handler_error');
      expect(env.error.message).toContain('handler exploded');
    }
  });

  it('slow handler times out with timeout envelope', async () => {
    const r = testRouter(30); // 30ms rpc timeout
    const env = await r.dispatch({ type: 'goal_create', goal_description: 'g', time_period: 1 }, sender(1));
    expect(env?.ok).toBe(false);
    if (env && !env.ok) expect(env.error.code).toBe('timeout');
  });

  it('event messages run the handler and reply undefined (no reply)', async () => {
    const r = testRouter();
    let ran = false;
    r.register('signals', 'event', () => {
      ran = true;
    });
    const env = await r.dispatch({ type: 'signals' }, sender(2));
    expect(env).toBeUndefined();
    expect(ran).toBe(true);
  });

  it('failing event handler is logged but still replies nothing', async () => {
    const r = testRouter();
    r.register('click_probe', 'event', () => {
      throw new Error('event boom');
    });
    await expect(
      r.dispatch({ type: 'click_probe' }, sender(2)),
    ).resolves.toBeUndefined();
  });
});

describe('router pending table (deferred replies)', () => {
  it('createPending resolves when resolvePending delivers the envelope', async () => {
    const r = testRouter();
    const requestId = newRequestId();
    const pending = r.createPending(requestId, { tabId: 5 });
    expect(r.pendingCount()).toBe(1);

    const delivered = r.resolvePending(
      requestId,
      { ok: true, data: { fields: [] } },
      5,
    );
    expect(delivered).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, data: { fields: [] } });
    expect(r.pendingCount()).toBe(0);
  });

  it('resolvePending with wrong tabId does not match', async () => {
    const r = testRouter();
    const requestId = newRequestId();
    const pending = r.createPending(requestId, { tabId: 5 });
    expect(r.resolvePending(requestId, { ok: true, data: 1 }, 9)).toBe(false);
    // correct tab still resolves
    expect(r.resolvePending(requestId, { ok: true, data: 2 }, 5)).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, data: 2 });
  });

  it('pending entry times out with a timeout envelope', async () => {
    const r = new Router({ pendingTimeoutMs: 30 });
    const requestId = newRequestId();
    const pending = r.createPending(requestId, { tabId: 1 });
    const env = await pending;
    expect(env.ok).toBe(false);
    if (!env.ok) expect(env.error.code).toBe('timeout');
    expect(r.pendingCount()).toBe(0);
  });
});

describe('newRequestId', () => {
  it('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 100 }, () => newRequestId()));
    expect(ids.size).toBe(100);
  });
});
