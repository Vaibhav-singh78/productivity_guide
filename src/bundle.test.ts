import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const FORBIDDEN = [
  'picker_activate',
  'picker_result',
  'picker_cancelled',
  'picker_query',
  'crawl_request',
  'crawler_content',
  'bridge_hello',
];

async function bundle(entry: string, format: 'iife' | 'esm'): Promise<string> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format,
    target: 'chrome120',
    logLevel: 'silent',
  });
  return result.outputFiles[0]?.text ?? '';
}

describe('P3 bundle check (companion split — no picker/crawler code)', () => {
  it('content bundle ships the scraper and none of the companion messages', async () => {
    const code = await bundle('src/content/index.ts', 'iife');

    expect(code).toContain('forms_result');
    expect(code).toContain('prefill_result');
    expect(code).toContain('pushState');
    expect(code).toContain('click_probe');

    for (const forbidden of FORBIDDEN) {
      expect(code, forbidden).not.toContain(forbidden);
    }
  });

  it('service worker bundle routes scraper replies and none of the companion messages', async () => {
    const code = await bundle('src/sw.ts', 'esm');

    expect(code).toContain('forms_result');
    expect(code).toContain('prefill_result');
    expect(code).toContain('dev_scraper');
    expect(code).toContain('webNavigation');

    for (const forbidden of FORBIDDEN) {
      expect(code, forbidden).not.toContain(forbidden);
    }
  });
});
