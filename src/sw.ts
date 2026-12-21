// Service worker entry — composition root boots the orchestrator last-ish:
// bootstrap() opens storage, wires routes/events, registers onMessage last.
import { devConsole } from './orchestrator/devConsole';
import { bootstrap } from './orchestrator/lifecycle';

bootstrap().catch((err: unknown) => {
  console.error('[orchestrator] bootstrap failed', err);
});

// Dev affordance for the SW DevTools console (orchestrator §3): commands sent
// from the SW console can't reach the SW's own onMessage, so the flows are
// exposed directly. Unreachable from pages/content scripts.
(globalThis as Record<string, unknown>).__pg = devConsole;
