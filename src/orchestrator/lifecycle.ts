/**
 * Lifecycle — orchestrator §1.7/§1.8: composition root. Bootstrap order:
 * storage open/migrate → repos+change events → search → inference (async) →
 * timer reconcile → chrome-event subscriptions → onMessage registered LAST.
 * Component init failures degrade that path only (§1.11).
 */
import { exportData, getDB, importData } from '../components/storage';
import { Router, router } from './router';
import { clearTabSignals, setTabSignals } from './sessionCache';

export type ComponentHooks = {
  initSearch?: () => void | Promise<void>;
  initInference?: () => void | Promise<void>;
  reconcileTimer?: () => void | Promise<void>;
};

export type ChromeEventHandlers = {
  onAlarm?: (alarm: chrome.alarms.Alarm) => void;
  onTabCreated?: (tab: chrome.tabs.Tab) => void;
  onTabActivated?: (activeInfo: chrome.tabs.OnActivatedInfo) => void;
  onTabUpdated?: (
    tabId: number,
    changeInfo: chrome.tabs.OnUpdatedInfo,
    tab: chrome.tabs.Tab,
  ) => void;
  onTabRemoved?: (tabId: number) => void;
  onCommitted?: (
    details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
  ) => void;
  onFocusChanged?: (windowId: number) => void;
  onNotificationClicked?: (notificationId: string) => void;
};

type BootstrapOptions = {
  components?: ComponentHooks;
  /** Test override — merged over the defaults (§1.8 wiring). */
  chromeHandlers?: Partial<ChromeEventHandlers>;
  router?: Router;
};

async function runIsolated(name: string, fn?: () => void | Promise<void>): Promise<void> {
  try {
    await fn?.();
  } catch (err) {
    console.error(`[orchestrator] "${name}" init failed — path degraded`, err);
  }
}

/** Default chrome-event wiring (orchestrator §1.8). */
function defaultChromeHandlers(): ChromeEventHandlers {
  return {
    // P6: timer → alarm_log + focus detection + alert surface
    onAlarm: (alarm) => console.info('[timer] alarm fired (stub)', alarm.name),
    // P4: inference stage-1 warm-up on tab events
    onTabCreated: () => undefined,
    onTabActivated: () => undefined,
    // P3/P7: auto-prefill when a page finishes loading (`changeInfo.status === 'complete'`)
    onTabUpdated: () => undefined,
    // Real: signals cache dies with its tab (§1.8)
    onTabRemoved: (tabId) => {
      void clearTabSignals(tabId).catch((err: unknown) =>
        console.error('[orchestrator] session cache clear failed', err),
      );
    },
    // P6: redirection evidence for completion criteria
    onCommitted: () => undefined,
    // P6: timer focus detection (unfocused → OS toast)
    onFocusChanged: () => undefined,
    // §1.8: clicking the OS toast focuses Chrome
    onNotificationClicked: () => {
      void (async () => {
        try {
          const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
          if (win.id !== undefined) await chrome.windows.update(win.id, { focused: true });
        } catch (err) {
          console.error('[orchestrator] focus Chrome window failed', err);
        }
      })();
    },
  };
}

/** Wire every message route the router knows about (composition, not logic). */
export function registerRoutes(target: Router): void {
  target.register('echo', 'rpc', (msg) => msg.payload ?? null);

  target.register('export', 'rpc', () => exportData());
  target.register('import', 'rpc', async (msg) => {
    await importData(msg.bundle);
    return { imported: true };
  });
  target.register('badge_refresh', 'rpc', () => ({
    pending: 0,
    success: 0,
    failure: 0, // P8: real counts from storage/timer change events
  }));

  const cacheSignals = async (
    signals: Parameters<typeof setTabSignals>[1],
    sender: chrome.runtime.MessageSender,
  ): Promise<void> => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
      console.warn('[orchestrator] signals message without sender.tab');
      return;
    }
    await setTabSignals(tabId, signals);
  };

  target.register('signals', 'event', (msg, ctx) =>
    cacheSignals(msg.signals, ctx.sender),
  );
  target.register('route_change', 'event', (msg, ctx) =>
    cacheSignals(msg.signals, ctx.sender),
  );
  target.register('click_probe', 'event', () => {
    // P6: timer consumes as from_marking evidence — no-op for now
  });
}

/** Subscribe chrome events → handlers. Returns an unsubscribe fn (tests). */
export function subscribeChromeEvents(
  handlers: Partial<ChromeEventHandlers>,
): () => void {
  // `never` params keep chrome's specific listener types assignable (contravariance).
  type AnySource = {
    addListener: (fn: never) => void;
    removeListener?: (fn: never) => void;
  };
  const wired: Array<() => void> = [];

  const on = (source: AnySource, key: keyof ChromeEventHandlers): void => {
    const handler = handlers[key];
    if (!handler) return;
    const fn = handler as never;
    source.addListener(fn);
    if (source.removeListener) {
      const remover = source.removeListener;
      wired.push(() => remover(fn));
    }
  };

  on(chrome.alarms.onAlarm, 'onAlarm');
  on(chrome.tabs.onCreated, 'onTabCreated');
  on(chrome.tabs.onActivated, 'onTabActivated');
  on(chrome.tabs.onUpdated, 'onTabUpdated');
  on(chrome.tabs.onRemoved, 'onTabRemoved');
  on(chrome.webNavigation.onCommitted, 'onCommitted');
  on(chrome.windows.onFocusChanged, 'onFocusChanged');
  on(chrome.notifications.onClicked, 'onNotificationClicked');

  return () => {
    for (const remove of wired) remove();
    wired.length = 0;
  };
}

/** Register the onMessage listener LAST so no message hits half-built state. */
export function registerOnMessage(target: Router): void {
  chrome.runtime.onMessage.addListener(
    (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
      if (target.kindOf(message) === 'event') {
        void target.dispatch(message, sender); // fire-and-forget — never replies
        return false;
      }
      void target.dispatch(message, sender).then(sendResponse);
      return true; // async reply channel
    },
  );
}

export async function bootstrap(options: BootstrapOptions = {}): Promise<void> {
  const target = options.router ?? router;

  // 1. storage open + migrate (hard requirement — everything builds on it)
  await getDB();

  // 2. repos + change events — lazy by construction (repos open on first use)
  // 3. search — subscribes dirty (P5)
  await runIsolated('search', options.components?.initSearch);
  // 4. inference — kicked off async, never awaited (§1.7, failure isolation)
  void runIsolated('inference', options.components?.initInference);
  // 5. timer reconcile — idempotent chrome.alarms sync (P6)
  await runIsolated('timer reconcile', options.components?.reconcileTimer);

  registerRoutes(target);

  // 6. chrome-event subscriptions
  const handlers: ChromeEventHandlers = {
    ...defaultChromeHandlers(),
    ...options.chromeHandlers,
  };
  subscribeChromeEvents(handlers);

  // 7. onMessage last
  registerOnMessage(target);

  console.info('[orchestrator] bootstrap complete');
}
