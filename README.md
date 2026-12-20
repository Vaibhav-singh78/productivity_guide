# productivity-guide

Chrome extension (MV3) — task manager and productivity guide: explicit page markings, semantic search, form capture/prefill, goal-linked alarms with completion criteria.

## Commands

| Command | Purpose |
|---|---|
| `npm install` | Install dependencies |
| `npm run build` | Bundle service worker + content script into `dist/` |
| `npm run dev` | Build in watch mode |
| `npm run typecheck` | TypeScript strict check (no emit) |
| `npm run lint` | ESLint |
| `npm test` | Vitest unit tests |

## Specs

Behavior is specified in the `*_decisions.md` docs (source of truth); sequencing lives in `development_plan.md`. Business entities: `src/classes.ts`.
