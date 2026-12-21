/**
 * Minimal chrome.* mock for orchestrator unit tests — only the surfaces the
 * orchestrator touches: runtime.onMessage, storage.session, and the chrome
 * events wired by lifecycle.ts. Install before importing orchestrator modules.
 */

type Listener = (...args: never[]) => void;

type EventSource = {
  listeners: Listener[];
  addListener: (fn: Listener) => void;
  removeListener: (fn: Listener) => void;
  emit: (...args: unknown[]) => void;
};

function eventSource(): EventSource {
  const listeners: Listener[] = [];
  return {
    listeners,
    addListener: (fn) => {
      listeners.push(fn);
    },
    removeListener: (fn) => {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    emit: (...args) => {
      for (const fn of [...listeners]) {
        (fn as (...a: unknown[]) => void)(...args);
      }
    },
  };
}

export type ChromeMock = {
  runtime: { onMessage: EventSource };
  session: Map<string, unknown>;
  events: {
    alarms: EventSource;
    onCreated: EventSource;
    onActivated: EventSource;
    onUpdated: EventSource;
    onRemoved: EventSource;
    onCommitted: EventSource;
    onFocusChanged: EventSource;
    onNotificationClicked: EventSource;
  };
  /** Simulate an incoming runtime message through the registered listeners. */
  sendMessage: (message: unknown, sender?: object) => Promise<unknown>;
  /** Everything surfaces pushed via chrome.runtime.sendMessage. */
  outbox: unknown[];
  /** Everything the SW pushed to tabs via chrome.tabs.sendMessage. */
  tabMessages: { tabId: number; message: unknown }[];
  /** Tab ids whose tabs.sendMessage fails with "no receiving end". */
  failTabs: Set<number>;
  /** Result of chrome.tabs.query (active-tab resolution in flows). */
  queryResult: chrome.tabs.Tab[];
  registrationOrder: string[];
};

export function installChromeMock(): ChromeMock {
  const session = new Map<string, unknown>();
  const registrationOrder: string[] = [];
  const outbox: unknown[] = [];
  const tabMessages: { tabId: number; message: unknown }[] = [];
  const failTabs = new Set<number>();
  const queryResult: chrome.tabs.Tab[] = [
    { id: 1, active: true, windowId: 1 } as chrome.tabs.Tab,
  ];

  const runtimeOnMessage = eventSource();
  const mock: ChromeMock = {
    runtime: { onMessage: runtimeOnMessage },
    session,
    events: {
      alarms: eventSource(),
      onCreated: eventSource(),
      onActivated: eventSource(),
      onUpdated: eventSource(),
      onRemoved: eventSource(),
      onCommitted: eventSource(),
      onFocusChanged: eventSource(),
      onNotificationClicked: eventSource(),
    },
    outbox,
    tabMessages,
    failTabs,
    queryResult,
    registrationOrder,
    // Real Chrome delivers to EVERY listener; first responder wins.
    sendMessage: async (message, sender = {}) =>
      new Promise<unknown>((resolve) => {
        outbox.push(message);
        let responded = false;
        let result: unknown;
        let keepAlive = false;
        const sendResponse = (response: unknown): void => {
          if (responded) return;
          responded = true;
          result = response;
        };
        for (const listener of [...runtimeOnMessage.listeners]) {
          const keep = (listener as (
            m: unknown,
            s: unknown,
            cb: (r: unknown) => void,
          ) => unknown)(message, sender, sendResponse);
          if (keep === true) keepAlive = true;
        }
        if (responded) {
          resolve(result);
          return;
        }
        if (keepAlive) {
          const started = Date.now();
          const tick = (): void => {
            if (responded) {
              resolve(result);
            } else if (Date.now() - started > 250) {
              resolve(undefined);
            } else {
              setTimeout(tick, 1);
            }
          };
          tick();
          return;
        }
        resolve(undefined);
      }),
  };

  const sessionArea = {
    get: async (keys: string | string[] | Record<string, unknown> | null) => {
      if (keys === null) return Object.fromEntries(session);
      if (typeof keys === 'string') {
        return session.has(keys) ? { [keys]: session.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (session.has(k)) out[k] = session.get(k);
        }
        return out;
      }
      // object with defaults
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(keys)) {
        out[k] = session.has(k) ? session.get(k) : v;
      }
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) session.set(k, v);
    },
    remove: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) session.delete(k);
    },
  };

  const track = (name: string, source: EventSource): EventSource => {
    const originalAdd = source.addListener;
    source.addListener = (fn) => {
      registrationOrder.push(name);
      originalAdd(fn);
    };
    return source;
  };

  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      onMessage: track('runtime.onMessage', runtimeOnMessage),
      sendMessage: mock.sendMessage,
    },
    storage: { session: sessionArea },
    alarms: { onAlarm: track('alarms.onAlarm', mock.events.alarms) },
    tabs: {
      onCreated: track('tabs.onCreated', mock.events.onCreated),
      onActivated: track('tabs.onActivated', mock.events.onActivated),
      onUpdated: track('tabs.onUpdated', mock.events.onUpdated),
      onRemoved: track('tabs.onRemoved', mock.events.onRemoved),
      query: async () => mock.queryResult,
      // SW → content script: recorded, then delivered to the shared listener
      // registry (content + SW listeners coexist in tests).
      sendMessage: async (tabId: number, message: unknown) => {
        if (failTabs.has(tabId)) {
          throw new Error(
            'Could not establish connection. Receiving end does not exist.',
          );
        }
        tabMessages.push({ tabId, message });
        await mock.sendMessage(message, { tab: { id: tabId } });
        return undefined;
      },
    },
    webNavigation: {
      onCommitted: track('webNavigation.onCommitted', mock.events.onCommitted),
    },
    windows: {
      onFocusChanged: track('windows.onFocusChanged', mock.events.onFocusChanged),
      getLastFocused: async () => ({ id: 1 }),
      update: async () => ({ id: 1 }),
    },
    notifications: {
      onClicked: track(
        'notifications.onClicked',
        mock.events.onNotificationClicked,
      ),
    },
    action: { setBadgeText: async () => undefined },
  };

  return mock;
}

export function uninstallChromeMock(): void {
  delete (globalThis as Record<string, unknown>).chrome;
}
