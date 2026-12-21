/**
 * Prefill applier — scraper_decisions.md §3: match by DOM_path with a
 * label/name fallback, never overwrite, defense-in-depth sensitive re-check,
 * React/Vue-safe fill (native value setter + input/change/blur events).
 */
import type { form_detail } from '../../classes';
import { deriveLabel, isCapturable, isSensitiveField } from './forms';

export type PrefillResult = { filled: number; skipped: number };

function findByPath(doc: Document, path: string): Element | null {
  if (!path) return null;
  try {
    return doc.querySelector(path);
  } catch {
    return null;
  }
}

function sameText(a: string, b: string): boolean {
  const left = a.replace(/\s+/g, ' ').trim().toLowerCase();
  const right = b.replace(/\s+/g, ' ').trim().toLowerCase();
  return left.length > 0 && left === right;
}

function findByLabel(doc: Document, field: form_detail): Element | null {
  if (!field.label.trim()) return null;
  for (const el of doc.querySelectorAll('input, textarea, select')) {
    if (!isCapturable(el)) continue;
    if (sameText(deriveLabel(el), field.label)) return el;
    const name = el.getAttribute('name') ?? '';
    if (name && sameText(name, field.label)) return el;
  }
  return null;
}

function readValue(el: Element): string {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return el.value;
  }
  return '';
}

function nativeSetValue(el: Element, value: string): boolean {
  let proto: object | undefined;
  if (el instanceof HTMLSelectElement) proto = HTMLSelectElement.prototype;
  else if (el instanceof HTMLTextAreaElement) proto = HTMLTextAreaElement.prototype;
  else if (el instanceof HTMLInputElement) proto = HTMLInputElement.prototype;
  if (!proto) return false;

  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else (el as HTMLInputElement).value = value;

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return readValue(el) === value;
}

/** Apply stored form fields to the live DOM (scraper §3 flow steps 1–5). */
export function applyPrefill(
  doc: Document,
  fields: form_detail[],
): PrefillResult {
  let filled = 0;
  let skipped = 0;

  for (const field of fields) {
    const el = findByPath(doc, field.DOM_path) ?? findByLabel(doc, field);
    if (!el || !isCapturable(el) || isSensitiveField(el)) {
      skipped += 1;
      continue;
    }
    if (readValue(el) !== '') {
      skipped += 1;
      continue;
    }
    if (nativeSetValue(el, field.value)) filled += 1;
    else skipped += 1;
  }

  return { filled, skipped };
}
