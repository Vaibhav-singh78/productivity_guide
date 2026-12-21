// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { extractPageSignals } from './signals';

function fakeLocation(overrides: Partial<Location>): Location {
  return {
    href: 'https://x.test/a/b',
    hostname: 'x.test',
    pathname: '/a/b',
    ...overrides,
  } as Location;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  document.title = '';
  document.documentElement.lang = '';
});

describe('extractPageSignals (scraper §1.4)', () => {
  it('reads url, hostname, path segments, title and meta description', () => {
    document.head.innerHTML =
      '<meta name="description" content="A description here">';
    document.title = 'My Page';

    const signals = extractPageSignals(document, fakeLocation({}));

    expect(signals.url).toBe('https://x.test/a/b');
    expect(signals.hostname).toBe('x.test');
    expect(signals.path_segments).toEqual(['a', 'b']);
    expect(signals.title).toBe('My Page');
    expect(signals.meta_description).toBe('A description here');
    expect(signals.language).toBeUndefined();
  });

  it('falls back to og:title / og:description', () => {
    document.head.innerHTML =
      '<meta property="og:title" content="OG Title">' +
      '<meta property="og:description" content="OG Desc">';

    const signals = extractPageSignals(document, fakeLocation({}));

    expect(signals.title).toBe('OG Title');
    expect(signals.meta_description).toBe('OG Desc');
  });

  it('captures the html lang attribute when present', () => {
    document.documentElement.lang = 'en-GB';
    const signals = extractPageSignals(document, fakeLocation({}));
    expect(signals.language).toBe('en-GB');
  });

  it('extracts main-content excerpt, drops scripts, caps at 1000 chars', () => {
    document.body.innerHTML = `
      <nav>SIDE NAVIGATION THAT IS LONG</nav>
      <main>
        <h1>Main heading</h1>
        <p>Main body text.</p>
        <script>var secret = 'should never appear';</script>
        <style>.x { color: red }</style>
      </main>
      <p>Trailing outside main.</p>
    `;

    const signals = extractPageSignals(document, fakeLocation({}));

    expect(signals.text_excerpt).toContain('Main heading');
    expect(signals.text_excerpt).toContain('Main body text.');
    expect(signals.text_excerpt).not.toContain('should never appear');
    expect(signals.text_excerpt).not.toContain('SIDE NAVIGATION');
    expect(signals.text_excerpt.length).toBeLessThanOrEqual(1000);
  });

  it('caps long body text at 1000 characters', () => {
    document.body.innerHTML = `<main><p>${'lorem '.repeat(500)}</p></main>`;
    const signals = extractPageSignals(document, fakeLocation({}));
    expect(signals.text_excerpt).toHaveLength(1000);
  });

  it('works against the live document with default args', () => {
    document.title = 'Live';
    document.body.innerHTML = '<main>hello</main>';
    const signals = extractPageSignals();
    expect(signals.url).toBe(window.location.href);
    expect(signals.title).toBe('Live');
    expect(signals.text_excerpt).toBe('hello');
  });
});
