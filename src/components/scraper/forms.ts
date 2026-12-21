/**
 * Mark-time form scanner — scraper_decisions.md §1.7/§1.9/§1.10 and §3.
 * Captures non-sensitive fields only, with label priority, robust DOM paths,
 * and data_type inference. Pure DOM reads — no storage, no messaging.
 */

/** Mirrors `form_detail` pre-persist (scraper §6 `captured_field`). */
export type CapturedField = {
  label: string;
  DOM_path: string;
  data_type: string;
  value: string;
};

const SENSITIVE_NAME_PARTS = [
  'password',
  'passwd',
  'onetimecode',
  'otp',
  'cvv',
  'cvc',
  'csc',
  'cardnumber',
  'creditcard',
  'securitycode',
  'ssn',
];

const SENSITIVE_AUTOCOMPLETE = new Set([
  'one-time-code',
  'cc-number',
  'cc-csc',
]);

const CAPTURE_INPUT_TYPES = new Set([
  'text',
  'email',
  'url',
  'tel',
  'search',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
]);

const MAX_PATH_DEPTH = 12;
const MAX_LABEL_LENGTH = 120;

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Sensitive per scraper §1.7 — excluded from capture AND prefill. */
export function isSensitiveField(el: Element): boolean {
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  if (type === 'password') return true;

  const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (SENSITIVE_AUTOCOMPLETE.has(autocomplete)) return true;

  const id = normalizeToken(el.id ?? '');
  const name = normalizeToken(el.getAttribute('name') ?? '');
  return SENSITIVE_NAME_PARTS.some(
    (part) => id.includes(part) || name.includes(part),
  );
}

/** Field kinds prefill can meaningfully fill (scraper §3). */
export function isCapturable(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return true;
  }
  if (!(el instanceof HTMLInputElement)) return false;
  if (el.disabled) return false;
  return CAPTURE_INPUT_TYPES.has(el.type.toLowerCase());
}

/** data_type from `type` + `autocomplete` heuristics (scraper §1.9). */
export function inferDataType(el: Element): string {
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const ac = (el.getAttribute('autocomplete') ?? '').toLowerCase();

  if (type === 'email' || ac === 'email' || ac.endsWith('-email')) return 'email';
  if (type === 'tel' || ac === 'tel' || ac.startsWith('tel')) return 'tel';
  if (type === 'url' || ac === 'url') return 'url';
  if (type === 'number') return 'number';
  if (ac.includes('name')) return 'name';
  if (ac.startsWith('organization')) return 'organization';
  if (
    ac.includes('address') ||
    ac === 'country' ||
    ac === 'country-name' ||
    ac === 'postal-code'
  ) {
    return 'address';
  }
  if (ac.startsWith('bday') || type === 'date' || type === 'datetime-local') {
    return 'date';
  }
  return 'text';
}

/** Ids that survive re-renders vs framework-generated churn (scraper §1.10). */
export function isStableId(id: string): boolean {
  if (!id || id.length > 50) return false;
  if (/[:«»]/.test(id)) return false;
  if (/\d{4,}/.test(id)) return false;
  if (/-[0-9a-f]{8,}/i.test(id)) return false;
  if (/^(react|ember|yui|gwt|dojo|radix|headlessui|aria|ext|cx)-/i.test(id)) {
    return false;
  }
  if (/^(id|input|field|element|item|node|el)[-_]?\d+$/i.test(id)) return false;
  return true;
}

function isStableClass(name: string): boolean {
  if (!name || name.length > 40) return false;
  if (/\d{3,}/.test(name)) return false;
  if (/[0-9a-f]{8,}/i.test(name)) return false;
  return !/^(is|has|js|ng|sc|css|vue|svelte|active|open|closed|selected|hidden|show|hide|focus|hover)[-_]/i.test(
    name,
  );
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/([^\w-])/g, '\\$1');
}

function segmentFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const stableClass = [...el.classList].find((cls) => isStableClass(cls));
  const base = stableClass ? `${tag}.${cssEscape(stableClass)}` : tag;

  const parent = el.parentElement;
  if (!parent) return base;
  const sameTagSiblings = [...parent.children].filter(
    (child) => child.tagName === el.tagName,
  );
  if (sameTagSiblings.length <= 1) return base;

  const index = sameTagSiblings.indexOf(el);
  return `${base}:nth-of-type(${index + 1})`;
}

/** Robust CSS path: stable id/class ancestry, nth-of-type fallback, capped. */
export function buildDomPath(el: Element): string {
  const segments: string[] = [];
  let current: Element | null = el;
  let depth = 0;

  while (current && depth < MAX_PATH_DEPTH) {
    if (current.id && isStableId(current.id)) {
      segments.unshift(`#${cssEscape(current.id)}`);
      return segments.join(' > ');
    }
    segments.unshift(segmentFor(current));
    const parent: Element | null = current.parentElement;
    if (!parent || parent.tagName === 'HTML') break;
    current = parent;
    depth += 1;
  }

  return segments.join(' > ');
}

function labelText(label: Element | null | undefined): string {
  if (!label) return '';
  return normalizeText(label.textContent ?? '').slice(0, MAX_LABEL_LENGTH);
}

function precedingText(el: Element): string {
  let current: Element | null = el;
  for (let level = 0; level < 3 && current; level += 1) {
    let sibling: Node | null = current.previousSibling;
    while (sibling) {
      if (sibling.nodeType === Node.TEXT_NODE) {
        const text = normalizeText(sibling.textContent ?? '');
        if (text) return text.slice(0, MAX_LABEL_LENGTH);
      }
      sibling = sibling.previousSibling;
    }
    current = current.parentElement;
  }
  return '';
}

/** Label priority: `<label for>` → wrapping label → aria-label →
 *  placeholder → preceding text node (scraper §1.9). */
export function deriveLabel(el: Element): string {
  const doc = el.ownerDocument;

  if (el.id) {
    const forLabel = doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
    const text = labelText(forLabel);
    if (text) return text;
  }

  const wrapping = labelText(el.closest('label'));
  if (wrapping) return wrapping;

  const aria = normalizeText(el.getAttribute('aria-label') ?? '');
  if (aria) return aria.slice(0, MAX_LABEL_LENGTH);

  const placeholder = normalizeText(el.getAttribute('placeholder') ?? '');
  if (placeholder) return placeholder.slice(0, MAX_LABEL_LENGTH);

  return precedingText(el);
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

/** Scan the live DOM for capturable, non-sensitive fields (scraper §3). */
export function scanForms(doc: Document): CapturedField[] {
  const fields: CapturedField[] = [];
  for (const el of doc.querySelectorAll('input, textarea, select')) {
    if (!isCapturable(el)) continue;
    if (isSensitiveField(el)) continue;
    const name = normalizeText(el.getAttribute('name') ?? '');
    fields.push({
      label: deriveLabel(el) || name,
      DOM_path: buildDomPath(el),
      data_type: inferDataType(el),
      value: readValue(el),
    });
  }
  return fields;
}
