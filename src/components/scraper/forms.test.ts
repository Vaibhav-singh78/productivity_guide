// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildDomPath,
  deriveLabel,
  inferDataType,
  isSensitiveField,
  isStableId,
  scanForms,
} from './forms';

function setBody(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('isSensitiveField (scraper §1.7)', () => {
  it('matches password type, one-time-code and card autocomplete, name/id heuristics', () => {
    const doc = setBody(`
      <input type="password" name="pw">
      <input type="text" autocomplete="one-time-code">
      <input type="text" autocomplete="cc-number">
      <input type="text" autocomplete="cc-csc">
      <input type="text" name="user_password">
      <input type="text" name="card_number">
      <input type="text" id="otp-field">
      <input type="text" name="security_code">
    `);
    for (const el of doc.querySelectorAll('input')) {
      expect(isSensitiveField(el), el.outerHTML).toBe(true);
    }
  });

  it('does not flag ordinary fields', () => {
    const doc = setBody(`
      <input type="email" name="email" autocomplete="email">
      <input type="text" name="description">
      <input type="text" name="photo" id="address-line-1">
    `);
    for (const el of doc.querySelectorAll('input')) {
      expect(isSensitiveField(el), el.outerHTML).toBe(false);
    }
  });
});

describe('scanForms (scraper §1.9/§3)', () => {
  it('captures capturable fields and excludes sensitive/hidden/checkbox/button', () => {
    const doc = setBody(`
      <form>
        <label for="email">Email address</label>
        <input id="email" name="email" type="email" value="a@b.test">
        <div>Phone number <input name="phone" type="tel"></div>
        <input aria-label="Company" name="company" placeholder="Acme">
        <label>Street <input name="street" autocomplete="street-address"></label>
        <textarea name="bio"></textarea>
        <select name="role"><option value="a">A</option><option value="b">B</option></select>
        <input name="notes" type="text">
        <input name="card_number" type="text" value="4111">
        <input type="password" name="pw" value="x">
        <input type="hidden" name="csrf" value="tok">
        <input type="checkbox" name="terms" checked>
        <input type="submit" name="go" value="Go">
        <button type="submit">Save</button>
      </form>
    `);

    const fields = scanForms(doc);
    const byName = (name: string) =>
      fields.find((f) => f.DOM_path.includes(name) || f.label.toLowerCase().includes(name));

    expect(fields.map((f) => f.label)).toEqual(
      expect.arrayContaining([
        'Email address',
        'Phone number',
        'Company',
        'Street',
        'bio',
        'role',
        'notes',
      ]),
    );
    expect(fields).toHaveLength(7);
    expect(fields.some((f) => f.value === '4111')).toBe(false);
    expect(fields.some((f) => f.value === 'tok')).toBe(false);
    expect(fields.some((f) => f.value === 'x')).toBe(false);
    expect(byName('notes')?.value).toBe('');
    expect(fields.find((f) => f.label === 'Email address')?.data_type).toBe('email');
    expect(fields.find((f) => f.label === 'Phone number')?.data_type).toBe('tel');
    expect(fields.find((f) => f.label === 'Company')?.data_type).toBe('text');
    expect(fields.find((f) => f.label === 'Street')?.data_type).toBe('address');
    expect(fields.find((f) => f.label === 'role')?.value).toBe('a');

    for (const field of fields) {
      expect(doc.querySelector(field.DOM_path), field.DOM_path).toBeTruthy();
    }
  });

  it('falls back to the name attribute when no label exists', () => {
    const doc = setBody(`<input name="promo_code" type="text">`);
    const fields = scanForms(doc);
    expect(fields).toHaveLength(1);
    expect(fields[0]?.label).toBe('promo_code');
  });
});

describe('deriveLabel priority (scraper §1.9)', () => {
  it('prefers <label for> over aria-label and placeholder', () => {
    const doc = setBody(`
      <label for="x">For label</label>
      <input id="x" aria-label="Aria label" placeholder="Placeholder">
    `);
    expect(deriveLabel(doc.getElementById('x')!)).toBe('For label');
  });

  it('uses the wrapping label next', () => {
    const doc = setBody(`<label>Full name <input id="n" placeholder="P"></label>`);
    expect(deriveLabel(doc.getElementById('n')!)).toBe('Full name');
  });

  it('then aria-label, then placeholder, then preceding text', () => {
    const doc = setBody(`
      <input id="a" aria-label="Aria wins" placeholder="P">
      <input id="b" placeholder="Placeholder wins">
      <div>Zip code <input id="c"></div>
    `);
    expect(deriveLabel(doc.getElementById('a')!)).toBe('Aria wins');
    expect(deriveLabel(doc.getElementById('b')!)).toBe('Placeholder wins');
    expect(deriveLabel(doc.getElementById('c')!)).toBe('Zip code');
  });

  it('uses a text node across one wrapper level', () => {
    const doc = setBody(`
      <div>Section title <span><input id="deep"></span></div>
    `);
    expect(deriveLabel(doc.getElementById('deep')!)).toBe('Section title');
  });
});

describe('inferDataType (scraper §1.9)', () => {
  it('derives from type + autocomplete heuristics', () => {
    const doc = setBody(`
      <input id="i1" type="email">
      <input id="i2" type="text" autocomplete="tel">
      <input id="i3" type="url">
      <input id="i4" type="text" autocomplete="given-name">
      <input id="i5" type="text" autocomplete="organization">
      <input id="i6" type="text" autocomplete="street-address">
      <input id="i7" type="number">
      <input id="i8" type="text" autocomplete="email">
      <input id="i9" type="text">
      <input id="i10" type="date">
    `);
    const expected = [
      'email',
      'tel',
      'url',
      'name',
      'organization',
      'address',
      'number',
      'email',
      'text',
      'date',
    ];
    expected.forEach((type, index) => {
      expect(inferDataType(doc.getElementById(`i${index + 1}`)!), `i${index + 1}`).toBe(type);
    });
  });
});

describe('buildDomPath (scraper §1.10)', () => {
  it('uses a stable id when present', () => {
    const doc = setBody(`<div><input id="user-email" name="e"></div>`);
    const path = buildDomPath(doc.querySelector('input')!);
    expect(path).toBe('#user-email');
    expect(doc.querySelector(path)).toBe(doc.querySelector('input'));
  });

  it('falls back to class + nth-of-type ancestry and round-trips', () => {
    const doc = setBody(`
      <div class="row">
        <div class="cell"><input name="p1"></div>
        <div class="cell"><input name="p2"></div>
      </div>
      <div><input name="q1"><input name="q2"></div>
    `);
    const inputs = [...doc.querySelectorAll('input')];
    for (const input of inputs) {
      const path = buildDomPath(input);
      expect(doc.querySelector(path), path).toBe(input);
    }
    expect(buildDomPath(inputs[0]!)).toContain('div.cell');
    expect(buildDomPath(inputs[3]!)).toContain('input:nth-of-type(2)');
  });

  it('caps path depth', () => {
    const doc = setBody('<div id="depth-root"></div>');
    let parent = doc.getElementById('depth-root')!;
    for (let i = 0; i < 20; i += 1) {
      const div = document.createElement('div');
      parent.appendChild(div);
      parent = div;
    }
    const input = document.createElement('input');
    parent.appendChild(input);

    const path = buildDomPath(input);
    expect(path.split(' > ').length).toBeLessThanOrEqual(12);
    expect(path.endsWith('input')).toBe(true);
  });

  it('isStableId rejects framework-generated ids', () => {
    expect(isStableId('user-email')).toBe(true);
    expect(isStableId('main-nav')).toBe(true);
    expect(isStableId(':r1:')).toBe(false);
    expect(isStableId('react-root')).toBe(false);
    expect(isStableId('field12')).toBe(false);
    expect(isStableId('x'.repeat(60))).toBe(false);
    expect(isStableId('item-deadbeef1234')).toBe(false);
  });
});
