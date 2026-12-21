import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  noteClickProbe,
  noteCommit,
  onNavigationEvidence,
  resetNavigationEvidence,
  type NavigationEvidence,
} from '../components/scraper/navigationEvidence';

beforeEach(() => {
  resetNavigationEvidence();
});

afterEach(() => {
  vi.useRealTimers();
  resetNavigationEvidence();
});

describe('navigation evidence (scraper §1.11)', () => {
  it('pairs a fresh click_probe with the following commit', () => {
    noteClickProbe(4, 'https://target.test/', 'https://mark.test/page');
    const evidence = noteCommit({
      tabId: 4,
      url: 'https://target.test/landing',
      transition_type: 'link',
    });

    expect(evidence).toMatchObject({
      tabId: 4,
      url: 'https://target.test/landing',
      transition_type: 'link',
      click_target: 'https://target.test/',
      source_url: 'https://mark.test/page',
      from_marking: true,
    });
    expect(new Date(evidence.ts).toISOString()).toBe(evidence.ts);
  });

  it('a commit without a click is not from_marking', () => {
    const evidence = noteCommit({
      tabId: 1,
      url: 'https://auto.test/',
      transition_type: 'auto_topframe',
      transition_qualifiers: ['server_redirect'],
    });
    expect(evidence.from_marking).toBe(false);
    expect(evidence.source_url).toBeNull();
    expect(evidence.click_target).toBeNull();
    expect(evidence.transition_qualifiers).toEqual(['server_redirect']);
  });

  it('expires clicks older than the pairing window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'));
    noteClickProbe(2, 'https://target.test/', 'https://mark.test/page');

    vi.setSystemTime(new Date('2026-12-21T10:00:11.000Z'));
    const evidence = noteCommit({
      tabId: 2,
      url: 'https://target.test/',
      transition_type: 'link',
    });

    expect(evidence.from_marking).toBe(false);
    expect(evidence.source_url).toBeNull();
  });

  it('consumes the click so a second commit does not reuse it', () => {
    noteClickProbe(3, 'https://a.test/', 'https://mark.test/');
    noteCommit({ tabId: 3, url: 'https://a.test/', transition_type: 'link' });
    const second = noteCommit({
      tabId: 3,
      url: 'https://b.test/',
      transition_type: 'link',
    });
    expect(second.from_marking).toBe(false);
  });

  it('keeps clicks isolated per tab', () => {
    noteClickProbe(10, 'https://a.test/', 'https://mark.test/a');
    const otherTab = noteCommit({
      tabId: 11,
      url: 'https://b.test/',
      transition_type: 'link',
    });
    expect(otherTab.from_marking).toBe(false);

    const ownTab = noteCommit({
      tabId: 10,
      url: 'https://a.test/',
      transition_type: 'link',
    });
    expect(ownTab.from_marking).toBe(true);
  });

  it('publishes to subscribers and supports unsubscribe + reset', () => {
    const seen: NavigationEvidence[] = [];
    const stop = onNavigationEvidence((e) => seen.push(e));

    noteCommit({ tabId: 1, url: 'https://x.test/', transition_type: 'typed' });
    expect(seen).toHaveLength(1);

    stop();
    noteCommit({ tabId: 1, url: 'https://y.test/', transition_type: 'typed' });
    expect(seen).toHaveLength(1);

    const seenAfterReset: NavigationEvidence[] = [];
    onNavigationEvidence((e) => seenAfterReset.push(e));
    resetNavigationEvidence();
    noteCommit({ tabId: 1, url: 'https://z.test/', transition_type: 'typed' });
    expect(seenAfterReset).toHaveLength(0);
  });

  it('survives a throwing listener', () => {
    const seen: string[] = [];
    onNavigationEvidence(() => {
      throw new Error('listener boom');
    });
    onNavigationEvidence((e) => seen.push(e.url));

    const evidence = noteCommit({
      tabId: 1,
      url: 'https://x.test/',
      transition_type: 'link',
    });
    expect(evidence.url).toBe('https://x.test/');
    expect(seen).toEqual(['https://x.test/']);
  });
});
