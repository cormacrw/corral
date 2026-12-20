# Corral

Before planning or building anything, read [docs/README.md](docs/README.md). It indexes the PRD, the decisions that override it, and the precedence order between them.

Current phase: local-only POC, single user, agents run through the user's own locally authenticated `claude`, `codex` or `agy` (Antigravity) CLI (`docs/decisions.md` D18). Deployed as Docker containers on the user's home server, so nothing may assume macOS or hard-coded local paths (`docs/decisions.md` D12). Never handle model-provider credentials in Corral (see `docs/decisions.md` D1–D2).

## Commands

No local Docker or Postgres is needed. Node 26 runs the TypeScript directly.

- `pnpm dev`: web, server (Factory), Stable, Reins, Library, the MCP gateway and a runner for this checkout, on free ports written to `.corral/dev.json`. Stable runs as its own process here; the demo and tests run it inside the server (`docs/decisions.md` D34)
- `pnpm dev:demo`: web and `apps/demo-svc` (every service in one process) on seeded demo data (every board state, Inbox items, Plan threads, PRs), with a fake GitHub and no agents. Use it to see or check UI without setting anything up. `--reseed` starts the data over, and `pnpm seed:demo` rebuilds it while nothing runs on it. The data is in `.corral/demo/server`, apart from `pnpm dev`'s. It is seeded through the real flows (`apps/factory-svc/src/demo/scenarios.ts`, driven by the tests' fake runner and fake GitHub), so extend the story there, never by writing rows, and keep at most one task runnable at a time
- `pnpm run check`: the full gate (lint, typecheck, build, tests). Agent runs check what their prompt asks for, because `CORRAL_CHECK_SCOPE`, which the runner sets, narrows it: `targeted` runs lint and typecheck only, because required CI runs the tests, so run the test files your change touches; `none` returns at once; unset runs everything. `CORRAL_CHECK_CPUS` sets its parallelism (default 2), for Turbo tasks and each Vitest process's workers. Never add concurrency, worker or timeout flags: a timeout in a suite that passes alone means too much ran at once, so don't raise one test's limit
- One test file: `pnpm --filter @corral/factory-svc exec vitest run src/x.test.ts`
- Postgres cases are skipped unless `CORRAL_DATABASE_URL` is set, and concurrency is only proven there (D14). To run them, point it at any Postgres where the user can create databases, for example `CORRAL_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm --filter @corral/factory-svc test`, or start one with `startTestPostgres` from `@corral/db/test-setup`: it returns `{ url, close }`; pass the URL as `CORRAL_DATABASE_URL` to the test subprocess and call `close` in `finally`. In a test, get the database from `databaseFixture` or `requireDatabase` (`packages/backend/db/src/testing.ts`), which check the environment when they run, never at import
- `pnpm --filter @corral/factory-svc perf`: seeded API benchmark of query counts, latency and payload size, about 3 minutes. `CORRAL_PERF_OUT=<file>` writes the JSON; set `CORRAL_DATABASE_URL` for Postgres numbers
- `pnpm --filter @corral/db generate`: a new migration from `schema.ts`. Never edit an existing one

## Implementation notes

How the code works and why is in the Library (D38): search it with `library_search` and read pages with `library_read` before reading the code. This repository has no wiki. Explain why a change is shaped the way it is (decisions, trade-offs, rejected options) in its PR description, which is where the Library learns it.

## Writing tests

A test should fail only when behaviour breaks.

- Assert what was sent (the API call and payload, the emitted event, the navigation), what a user can see change for given data, state that must survive something (drafts, selection, the cache through a live refresh) and branches in logic.
- Don't assert exact copy, labels, classes, icon names, layout or DOM order, props passed to a stub, a component's internals, or prompt wording. Check a key fact with `toContain` (a ref, a count, a name); for prompts, assert that injected data and conditional sections are present or absent. Find elements by role, label or `data-testid`, never by class.
- Never use demo data as test input: `~/prototype/fixtures` and the mock API are for `pnpm dev:demo`. Build small inline data in the test.
- Test logic where it lives: composable and util tests with a fake `api` and `testQueryClient`. Mount a page only for behaviour that spans components.
- No fixed sleeps. Use fake timers, and wait for a positive outcome with `expect.poll` or `vi.waitFor`. Reset what a test changes in `afterEach`. Build dates that hold in any time zone, and sort rows before comparing unless the query has an `ORDER BY`.
- A check must be able to fail: a selector that matches nothing proves nothing.

Prototype build notes for design tasks (D20) are in [.corral/agents/designer.md](.corral/agents/designer.md).
