// Service worker entry — composition root boots the orchestrator last-ish:
// bootstrap() opens storage, wires routes/events, registers onMessage last.
import { bootstrap } from './orchestrator/lifecycle';

bootstrap().catch((err: unknown) => {
  console.error('[orchestrator] bootstrap failed', err);
});
