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
  registrationOrder: string[];
};

export function installChromeMock(): ChromeMock {
  const session = new Map<string, unknown>();
  const registrationOrder: string[] = [];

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
    registrationOrder,
    sendMessage: async (message, sender = {}) =>
      new Promise<unknown>((resolve) => {
        let responded = false;
        let result: unknown;
        const sendResponse = (response: unknown): void => {
          responded = true;
          result = response;
        };
        for (const listener of [...runtimeOnMessage.listeners]) {
          const keep = (listener as (
            m: unknown,
            s: unknown,
            cb: (r: unknown) => void,
          ) => unknown)(message, sender, sendResponse);
          if (keep === true && !responded) {
            // async reply channel — poll briefly for sendResponse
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
        }
        resolve(responded ? result : undefined);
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
      sendMessage: async () => undefined,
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
