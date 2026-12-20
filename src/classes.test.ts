import { describe, expect, it } from 'vitest';
import { hydrateCriteria, type CompletionContext } from './classes';

const ctx = (dwell_seconds: number, current_url = 'https://example.com'): CompletionContext => ({
  dwell_seconds,
  current_url,
  event_payload: null,
  now: '2026-12-20T12:00:00.000Z',
});

describe('hydrateCriteria', () => {
  it('rehydrates time criteria with working isSatisfied', () => {
    const raw = {
      kind: 'time' as const,
      time_period: 60,
      heartbeat_interval: 15,
      reset_mode: 'zero' as const,
    };
    const c = hydrateCriteria(raw);
    expect(c.isSatisfied(ctx(59))).toBe(false);
    expect(c.isSatisfied(ctx(60))).toBe(true);
  });

  it('rehydrates redirection criteria', () => {
    const c = hydrateCriteria({
      kind: 'redirection',
      target_url: 'https://example.com/done',
      navigation_mode: 'auto_only',
      parameters: [],
    });
    expect(c.isSatisfied(ctx(0, 'https://example.com/other'))).toBe(false);
    expect(c.isSatisfied(ctx(0, 'https://example.com/done'))).toBe(true);
  });

  it('rejects unknown kind', () => {
    expect(() => hydrateCriteria({ kind: 'bogus' } as never)).toThrow('unknown criteria kind');
  });
});
