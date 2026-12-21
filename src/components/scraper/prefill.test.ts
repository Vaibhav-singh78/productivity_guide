// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { form_detail } from '../../classes';
import { applyPrefill } from './prefill';

let seq = 0;
function field(overrides: Partial<form_detail>): form_detail {
  seq += 1;
  return {
    id: `f${seq}`,
    marking_id: 'm1',
    label: '',
    value: '',
    data_type: 'text',
    DOM_path: '',
    ...overrides,
  };
}

function setBody(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('applyPrefill (scraper §3)', () => {
  it('fills a matching field by DOM_path and dispatches input/change/blur', () => {
    const doc = setBody(`<input id="email" name="email" type="email">`);
    const el = doc.getElementById('email') as HTMLInputElement;
    const events: string[] = [];
    for (const type of ['input', 'change', 'blur']) {
      el.addEventListener(type, () => events.push(type));
    }

    const result = applyPrefill(doc, [field({ DOM_path: '#email', value: 'a@b.test' })]);

    expect(result).toEqual({ filled: 1, skipped: 0 });
    expect(el.value).toBe('a@b.test');
    expect(events).toEqual(['input', 'change', 'blur']);
  });

  it('never overwrites a non-empty field', () => {
    const doc = setBody(`<input id="phone" name="phone" value="555">`);
    const result = applyPrefill(doc, [
      field({ DOM_path: '#phone', value: '999' }),
    ]);
    expect(result).toEqual({ filled: 0, skipped: 1 });
    expect((doc.getElementById('phone') as HTMLInputElement).value).toBe('555');
  });

  it('re-checks sensitivity and skips password targets (defense in depth)', () => {
    const doc = setBody(`<input id="pw" name="pw" type="password">`);
    const result = applyPrefill(doc, [
      field({ DOM_path: '#pw', label: 'user_password', value: 'secret' }),
    ]);
    expect(result).toEqual({ filled: 0, skipped: 1 });
    expect((doc.getElementById('pw') as HTMLInputElement).value).toBe('');
  });

  it('falls back to label/name matching when the stored path misses', () => {
    const doc = setBody(`
      <label for="mail">Email address</label>
      <input id="mail" name="mail" type="email">
      <input name="company" aria-label="Company">
    `);
    const result = applyPrefill(doc, [
      field({ DOM_path: '#gone-after-rerender', label: 'Email address', value: 'x@y.test' }),
      field({ DOM_path: 'div[', label: 'Company', value: 'Acme' }),
    ]);
    expect(result).toEqual({ filled: 2, skipped: 0 });
    expect((doc.getElementById('mail') as HTMLInputElement).value).toBe('x@y.test');
    expect((doc.querySelector('[name="company"]') as HTMLInputElement).value).toBe('Acme');
  });

  it('fills selects and textareas', () => {
    const doc = setBody(`
      <select id="role"><option value="">Pick…</option><option value="a">A</option><option value="b">B</option></select>
      <textarea id="bio"></textarea>
    `);
    const result = applyPrefill(doc, [
      field({ DOM_path: '#role', value: 'b' }),
      field({ DOM_path: '#bio', value: 'hello' }),
    ]);
    expect(result).toEqual({ filled: 2, skipped: 0 });
    expect(doc.getElementById('role')).toBeInstanceOf(HTMLSelectElement);
    expect((doc.getElementById('role') as HTMLSelectElement).value).toBe('b');
    expect((doc.getElementById('bio') as HTMLTextAreaElement).value).toBe('hello');
  });

  it('skips when a select has no matching option', () => {
    const doc = setBody(`<select id="role"><option value="a">A</option></select>`);
    const result = applyPrefill(doc, [field({ DOM_path: '#role', value: 'zzz' })]);
    expect(result).toEqual({ filled: 0, skipped: 1 });
  });

  it('skips fields that match nothing at all', () => {
    const doc = setBody(`<input id="only" name="only">`);
    const result = applyPrefill(doc, [
      field({ DOM_path: '#missing', label: 'Nothing Like This' }),
    ]);
    expect(result).toEqual({ filled: 0, skipped: 1 });
  });

  it('uses the native prototype value setter (React/Vue-safe)', () => {
    const doc = setBody(`<input id="email" name="email">`);
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    );
    expect(descriptor?.set).toBeDefined();

    let setterCalls = 0;
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      configurable: true,
      get() {
        return descriptor!.get!.call(this);
      },
      set(value: string) {
        setterCalls += 1;
        descriptor!.set!.call(this, value);
      },
    });

    try {
      const result = applyPrefill(doc, [
        field({ DOM_path: '#email', value: 'native@setter.test' }),
      ]);
      expect(result.filled).toBe(1);
      expect(setterCalls).toBe(1);
      expect((doc.getElementById('email') as HTMLInputElement).value).toBe('native@setter.test');
    } finally {
      Object.defineProperty(HTMLInputElement.prototype, 'value', descriptor!);
    }
  });
});
