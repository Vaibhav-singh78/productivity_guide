/**
 * PageSignals extractor — scraper_decisions.md §1.4 (produces the contract
 * defined by inference_decisions.md §2). Extracted at page open and re-
 * extracted on SPA route change; the content script sends, the SW caches.
 */
import type { PageSignals } from '../inference/signals';

const EXCERPT_LIMIT = 1000;

const EXCLUDE_TAGS = ['script', 'style', 'noscript', 'template', 'svg'];

function metaContent(doc: Document, selector: string): string {
  return normalize(doc.querySelector(selector)?.getAttribute('content') ?? '');
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function textExcerpt(doc: Document): string {
  const root =
    doc.querySelector('main, article, [role="main"]') ?? doc.body;
  if (!root) return '';
  const clone = root.cloneNode(true) as Element;
  for (const tag of EXCLUDE_TAGS) {
    for (const node of clone.querySelectorAll(tag)) node.remove();
  }
  return normalize(clone.textContent ?? '').slice(0, EXCERPT_LIMIT);
}

export function extractPageSignals(
  doc: Document = document,
  loc: Location = window.location,
): PageSignals {
  const language = doc.documentElement.lang?.trim();
  return {
    url: loc.href,
    hostname: loc.hostname,
    path_segments: loc.pathname.split('/').filter(Boolean),
    title: normalize(doc.title) || metaContent(doc, 'meta[property="og:title"]'),
    meta_description:
      metaContent(doc, 'meta[name="description"]') ||
      metaContent(doc, 'meta[property="og:description"]'),
    text_excerpt: textExcerpt(doc),
    ...(language ? { language } : {}),
  };
}
