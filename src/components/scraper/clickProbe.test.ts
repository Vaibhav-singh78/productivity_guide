// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installClickProbe } from './clickProbe';

let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
});

describe('installClickProbe (scraper §1.11)', () => {
  it('reports anchor clicks with an absolute target url and ISO timestamp', () => {
    const report = vi.fn();
    uninstall = installClickProbe(report);
    document.body.innerHTML = '<a href="#section">Go</a><p>text</p>';

    document.querySelector('a')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    expect(report).toHaveBeenCalledTimes(1);
    const [targetUrl, ts] = report.mock.calls[0] as [string, string];
    expect(targetUrl).toBe(`${window.location.origin}${window.location.pathname}#section`);
    expect(new Date(ts).toISOString()).toBe(ts);
  });

  it('reports clicks on descendants of the anchor (closest match)', () => {
    const report = vi.fn();
    uninstall = installClickProbe(report);
    document.body.innerHTML = '<a href="#x"><span>inner</span></a>';

    document.querySelector('span')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toContain('#x');
  });

  it('ignores clicks outside anchors and javascript: hrefs', () => {
    const report = vi.fn();
    uninstall = installClickProbe(report);
    document.body.innerHTML = `
      <button type="button">btn</button>
      <a href="javascript:void(0)">js</a>
    `;

    document.querySelector('button')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    document.querySelector('a')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );

    expect(report).not.toHaveBeenCalled();
  });

  it('stops reporting after uninstall', () => {
    const report = vi.fn();
    const stop = installClickProbe(report);
    document.body.innerHTML = '<a href="#y">Go</a>';
    stop();

    document.querySelector('a')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    expect(report).not.toHaveBeenCalled();
  });
});
