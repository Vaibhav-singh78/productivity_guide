/**
 * Router — orchestrator_decisions.md §1.4/§1.10: type → handler dispatch,
 * envelope wrapping, timeouts, pending table for deferred replies.
 * Every RPC always replies or times out; events never reply (§1.5).
 */
import {
  errEnvelope,
  type Envelope,
  type ExtMessage,
  type ExtMessageType,
} from './protocol';

export type RouteKind = 'rpc' | 'event';

export type HandlerCtx = { sender: chrome.runtime.MessageSender };

type Handler = (message: ExtMessage, ctx: HandlerCtx) => unknown | Promise<unknown>;

type Route = { kind: RouteKind; handler: Handler };

type PendingEntry = {
  tabId: number | undefined;
  resolve: (envelope: Envelope) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type RouterOptions = {
  rpcTimeoutMs?: number;
  pendingTimeoutMs?: number;
};

const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const DEFAULT_PENDING_TIMEOUT_MS = 60_000;

class TimeoutError extends Error {}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TimeoutError(`timed out after ${ms}ms (${label})`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class Router {
  private readonly routes = new Map<string, Route>();
  private readonly pending = new Map<string, PendingEntry>();
  private readonly rpcTimeoutMs: number;
  private readonly pendingTimeoutMs: number;

  constructor(options: RouterOptions = {}) {
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.pendingTimeoutMs = options.pendingTimeoutMs ?? DEFAULT_PENDING_TIMEOUT_MS;
  }

  register<T extends ExtMessageType>(
    type: T,
    kind: RouteKind,
    handler: (
      message: Extract<ExtMessage, { type: T }>,
      ctx: HandlerCtx,
    ) => unknown | Promise<unknown>,
  ): void {
    this.routes.set(type, { kind, handler: handler as Handler });
  }

  /** 'event' = fire-and-forget (no reply). Unknown/invalid → 'rpc' so the
   *  caller always gets an error envelope instead of a hang (§1.4). */
  kindOf(message: unknown): RouteKind {
    if (
      message &&
      typeof message === 'object' &&
      typeof (message as { type?: unknown }).type === 'string'
    ) {
      return this.routes.get((message as { type: string }).type)?.kind ?? 'rpc';
    }
    return 'rpc';
  }

  /**
   * Dispatch one message. Returns the reply envelope for RPC kinds,
   * `undefined` for events (never replied).
   */
  async dispatch(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): Promise<Envelope | undefined> {
    const startedAt = Date.now();
    const tabId = sender.tab?.id;

    if (
      !message ||
      typeof message !== 'object' ||
      typeof (message as { type?: unknown }).type !== 'string'
    ) {
      this.log('bad_payload', tabId, Date.now() - startedAt, 'error');
      return errEnvelope('bad_payload', 'message must be an object with a string type');
    }

    const type = (message as { type: string }).type;
    const route = this.routes.get(type);

    if (!route) {
      this.log(type, tabId, Date.now() - startedAt, 'unknown_type');
      return errEnvelope('unknown_type', `unknown message type "${type}"`);
    }

    if (route.kind === 'event') {
      try {
        await route.handler(message as ExtMessage, { sender });
        this.log(type, tabId, Date.now() - startedAt, 'event');
      } catch (err) {
        console.error(`[router] event handler "${type}" failed`, err);
        this.log(type, tabId, Date.now() - startedAt, 'event_error');
      }
      return undefined;
    }

    try {
      const data = await withTimeout(
        Promise.resolve().then(() => route.handler(message as ExtMessage, { sender })),
        this.rpcTimeoutMs,
        type,
      );
      this.log(type, tabId, Date.now() - startedAt, 'ok');
      return { ok: true, data: data ?? null };
    } catch (err) {
      const envelope =
        err instanceof TimeoutError
          ? errEnvelope('timeout', errorMessage(err))
          : errEnvelope('handler_error', errorMessage(err));
      this.log(type, tabId, Date.now() - startedAt, envelope.error.code);
      return envelope;
    }
  }

  // ─── pending table (deferred replies: request_id + tabId, §1.5) ──────

  private pendingKey(requestId: string, tabId: number | undefined): string {
    return `${tabId ?? '-'}:${requestId}`;
  }

  /** Hold a slot for a reply that arrives in a later message.
   *  Resolves with a timeout envelope if nothing arrives in time. */
  createPending(
    requestId: string,
    options: { tabId?: number; timeoutMs?: number } = {},
  ): Promise<Envelope> {
    const key = this.pendingKey(requestId, options.tabId);
    const existing = this.pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      this.pending.delete(key);
      console.warn(`[router] pending "${key}" replaced`);
    }
    const timeoutMs = options.timeoutMs ?? this.pendingTimeoutMs;
    return new Promise<Envelope>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        console.warn(`[router] pending "${key}" timed out`);
        resolve(errEnvelope('timeout', `no reply for request_id "${requestId}" within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(key, { tabId: options.tabId, resolve, timer });
    });
  }

  /** Deliver a deferred reply. Returns false if no pending entry matched. */
  resolvePending(
    requestId: string,
    envelope: Envelope,
    tabId?: number,
  ): boolean {
    const key = this.pendingKey(requestId, tabId);
    const entry = this.pending.get(key);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(key);
    entry.resolve(envelope);
    return true;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  private log(
    type: string,
    tabId: number | undefined,
    ms: number,
    status: string,
  ): void {
    console.info('[router]', { type, tabId, ms, status });
  }
}

/** Singleton used by the service worker (fresh per SW wake). */
export const router = new Router();
