// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  installChromeMock,
  uninstallChromeMock,
  type ChromeMock,
} from '../../test/chromeMock';
import { setupScraper } from './content';

let mock: ChromeMock;
let stop: (() => void) | undefined;

beforeEach(() => {
  mock = installChromeMock();
  document.body.innerHTML = '';
});

afterEach(() => {
  stop?.();
  stop = undefined;
  uninstallChromeMock();
});

function drain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

describe('setupScraper (P3 content bundle)', () => {
  it('sends PageSignals on setup', async () => {
    document.title = 'Fixture';
    document.body.innerHTML = '<main>hello page</main>';

    stop = setupScraper();
    await drain();

    expect(mock.outbox).toContainEqual({
      type: 'signals',
      signals: expect.objectContaining({
        url: window.location.href,
        title: 'Fixture',
        text_excerpt: 'hello page',
      }),
    });
  });

  it('answers extract_forms with non-sensitive captured fields', async () => {
    document.body.innerHTML = `
      <form>
        <label for="email">Email address</label>
        <input id="email" name="email" type="email" value="a@b.test">
        <input name="card_number" type="text" value="4111">
        <input name="pw" type="password" value="x">
      </form>
    `;
    stop = setupScraper();

    await mock.sendMessage(
      { type: 'extract_forms', request_id: 'req-1' },
      { tab: { id: 9 } },
    );
    await drain();

    const reply = mock.outbox.find(
      (m) => (m as { type?: string }).type === 'forms_result',
    ) as { request_id: string; fields: { label: string; value: string }[] };
    expect(reply.request_id).toBe('req-1');
    expect(reply.fields).toHaveLength(1);
    expect(reply.fields[0]).toMatchObject({
      label: 'Email address',
      value: 'a@b.test',
    });
  });

  it('answers prefill with filled/skipped counts', async () => {
    document.body.innerHTML = `
      <input id="email" name="email">
      <input id="phone" name="phone" value="555">
    `;
    stop = setupScraper();

    await mock.sendMessage(
      {
        type: 'prefill',
        request_id: 'req-2',
        fields: [
          {
            id: 'f1',
            marking_id: 'm1',
            label: '',
            value: 'new@value.test',
            data_type: 'email',
            DOM_path: '#email',
          },
          {
            id: 'f2',
            marking_id: 'm1',
            label: '',
            value: '999',
            data_type: 'tel',
            DOM_path: '#phone',
          },
        ],
      },
      { tab: { id: 9 } },
    );
    await drain();

    expect(mock.outbox).toContainEqual({
      type: 'prefill_result',
      request_id: 'req-2',
      filled: 1,
      skipped: 1,
    });
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('new@value.test');
    expect((document.getElementById('phone') as HTMLInputElement).value).toBe('555');
  });

  it('sends route_change after an SPA navigation', async () => {
    stop = setupScraper();
    const before = mock.outbox.length;

    history.pushState({}, '', '/spa-route');
    await drain();

    const routeMessages = mock.outbox
      .slice(before)
      .filter((m) => (m as { type?: string }).type === 'route_change');
    expect(routeMessages).toHaveLength(1);
    expect(routeMessages[0]).toMatchObject({
      signals: { url: `${window.location.origin}/spa-route` },
    });
  });

  it('sends click_probe for anchor clicks', async () => {
    document.body.innerHTML = '<a href="#target">Go</a>';
    stop = setupScraper();

    document.querySelector('a')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    await drain();

    const probe = mock.outbox.find(
      (m) => (m as { type?: string }).type === 'click_probe',
    ) as { target_url: string; ts: string };
    expect(probe.target_url).toContain('#target');
    expect(new Date(probe.ts).toISOString()).toBe(probe.ts);
  });

  it('uninstalls listeners and stops reporting', async () => {
    stop = setupScraper();
    expect(mock.runtime.onMessage.listeners.length).toBe(1);

    stop();
    stop = undefined;
    expect(mock.runtime.onMessage.listeners.length).toBe(0);

    const before = mock.outbox.length;
    history.pushState({}, '', '/after-stop');
    await drain();
    expect(mock.outbox.length).toBe(before);
  });
});
