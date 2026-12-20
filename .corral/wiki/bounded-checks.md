# Bounded checks

Run `pnpm run check` for workspace lint, typecheck and tests plus root script
lint and typecheck. `CORRAL_CHECK_CPUS` is the single positive integer setting
(default 2). It limits simultaneous Turbo tasks and each Vitest process's
workers, including direct package test commands. Do not add concurrency, worker
or timeout flags. Existing database hook timeouts remain in the configs.

The root `pnpm run test` runs one package at a time. Vitest's worker cap is per
package, so Turbo's default parallelism in CI meant about 24 workers on 4 vCPUs,
and unrelated slow tests timed out at random (PGlite setup, subprocess tests).
A timeout in a suite that passes alone points here first: don't raise one test's
limit.

## CI jobs

`.github/workflows/ci.yml` runs on every push to a branch other than `main`.
`affected` picks the test jobs, which then start together with `static`, each
on its own 4 vCPU runner, so a run takes as long as its slowest job:

| Job | Runs | When | Postgres service |
|---|---|---|---|
| `affected` | `node scripts/ci-affected.ts`, which picks the test jobs below | Always | No |
| `static` | Lint, typecheck and build from the Turbo cache ([turbo-cache.md](turbo-cache.md)), and the two migration checks | Always | No |
| `test-factory (1/4)` to `(4/4)` | `vitest run --shard=<n>/4` in `apps/factory-svc` | factory-svc is affected | Yes, one per shard |
| `test-db` | `@corral/db`'s tests through the root `pnpm run test --filter=@corral/db --continue` | `@corral/db` is affected | Yes |
| `test-exit-codes` | The exit-status probes ([test-exit-status.md](test-exit-status.md)) | Any package is affected | Yes |
| `test-rest` | The other affected packages' tests through the root `pnpm run test --filter=<each> --continue`, still one package at a time | Any of them is affected | No |
| `ci` | Nothing but the others' results | Always | No |

- **`ci` is the required check.** It needs the other jobs, runs `if: always()`
  and fails unless `affected` and `static` succeeded and each test job either
  succeeded or was skipped because `affected` switched it off. A failed or
  cancelled job turns it red, and so does a failed `affected`: the test jobs
  are skipped then, and none of those skips count. Without `always()` it would
  be skipped when a job fails, and GitHub counts a skipped required check as
  passing. Add a new job to its `needs` and its step, or nothing gates on it.
- **Shards.** Vitest shards by file path, not duration, and every file lands in
  exactly one shard, so a shard is as slow as its slowest file. The shards don't
  stop each other (`fail-fast: false`), and `test-db` and `test-rest` pass Turbo `--continue`
  so a failing package doesn't stop the ones after it: one CI fix sees every failure. To change
  the count, change the matrix and both `/4`s.
- **`test-db` is separate** because `@corral/db` is the slowest package outside
  factory-svc (about 43s) and the only other one whose tests use real Postgres.
  In one job with the rest, that job ran about a minute longer than the slowest
  shard and set the run time. A new package whose tests read
  `CORRAL_DATABASE_URL` needs its own job with the service, and a name in
  `scripts/ci-affected.ts`, or its Postgres cases are skipped in CI.
- **Each shard is its own machine**, so each builds `corral_template_<key>` in
  its own Postgres and its own PGlite snapshot ([postgres-tests.md](postgres-tests.md)).
  The snapshot takes about 6s to build and is a 43 MB file, so caching it
  between runs wouldn't pay for its restore.
- **`CORRAL_CHECK_CPUS: 4`** in the shards, `test-db` and `test-rest`. A shard
  is the only Vitest process on its runner; `test-db` and `test-rest` run one
  package at a time.
- `.github/actions/setup` is the pnpm, Node and install steps every job but
  `affected` shares. `affected` installs nothing, so the test jobs start a few
  seconds after the push.

## Which tests a push runs

`scripts/ci-affected.ts` lists what the branch changed since it left `main`
(`git merge-base origin/main HEAD`, since CI runs on pushes and has no PR base)
and selects the packages those files belong to plus every package that depends
on them, through `package.json` workspace dependencies. A subtask branch is
compared with `main` too, which selects more than it changed. Selection is not
caching: `test` stays `cache: false` in `turbo.json`, so a selected package's
tests run fresh on every run, a re-run included.

| Change | Tests that run |
|---|---|
| A file in a package | That package and everything that depends on it |
| `docs/**`, `.corral/**`, a root `*.md` | None, unless a test declares it (below) |
| `pnpm-lock.yaml`, root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `.github/**`, `patches/**`, `scripts/ci-affected.ts`, and `turbo.json`'s `globalDependencies` (`eslint.config.mjs`, `scripts/check-cpus.ts`) | Every package |
| Any other file outside every package (`docker-compose.yml`, `deploy/**`, a new root file) | Every package |
| Nothing to compare with: no commit beyond `main`, or `origin/main` can't be found | Every package |

The two lists are `RUN_EVERYTHING` and `NO_TESTS` in the script. Its output is
in the `affected` job's log and run summary: the reason, and the packages
selected and not selected.

**A test that reads outside its package must declare it.** The selection only
knows `package.json` dependencies. A test, fixture or config that imports or
reads another package's files needs either that package as a workspace
dependency, or the paths as `$TURBO_ROOT$/` `inputs` on a `<package>#test` task
in `turbo.json`, which the script reads. An input inside another package's
folder also makes that package a dependency, so a change to what it depends on
selects the reader: `@corral/db` changes run the runner's tests, because they
read `scripts/deploy` and `@corral/scripts` depends on `@corral/db`. A package task replaces the `test` task
rather than adding to it, so repeat `cache: false` and `env`
(`scripts/ci-affected.test.ts` fails on a cached test task). Declared so far:

| Package | Reads | Declared as |
|---|---|---|
| `@corral/factory-svc` | `scripts/deploy/**` (`auto-deploy.test.ts`) and `apps/runner/src/**` (the delivery, integration and mixed-workflow fixtures) | `inputs` |
| `@corral/runner` | `scripts/deploy/**` (`host-updater.test.ts`) | `inputs` |
| `@corral/factory-ui` | Every layer's `apps/*/app/pages/**` (`page-patterns.test.ts`) | `inputs` |
| The UI apps | `packages/frontend/ui/vitest.shared.ts` and the `#layers/<name>/` aliases | Workspace dependencies they already had |
| Every package | `scripts/check-cpus.ts` from its Vitest config | `globalDependencies` |

**The nightly run** covers what a missed declaration lets through. The same
workflow runs on `main` at 03:17 UTC with every package selected, and
`workflow_dispatch` starts the same full run by hand on any branch. Pushes to
`main` still don't run CI and deploys don't wait for the nightly run (D16). A
failure reaches GitHub's failed-workflow notification; Corral does nothing
with it.

Local `pnpm run check` and `pnpm run test` run every package as before.

Developer runs check what the project's required CI leaves to them. The server
puts `checkScope` on the job, and the runner sets `CORRAL_CHECK_SCOPE` in the
agent's environment, the only `CORRAL_*` variable an agent sees:

| Run | Required checks | `CORRAL_CHECK_SCOPE` | Prompt asks for |
|---|---|---|---|
| First attempt, review round, CI fix, task rebase | Yes | `targeted` | Fast, relevant checks; a CI fix starts from what failed |
| Task conflict fix | Yes | `none` | No checks at all |
| Any | No | unset | The full local check |

Lint, typecheck and build replay from the project's Turbo cache, which the
runner shares between its worktrees ([turbo-cache.md](turbo-cache.md)).

Any project's check script can honour the variable. `scripts/check.ts` returns
at once on `none`, and runs lint and typecheck without the test suites on
`targeted`. `--review` and an unset variable run everything. A published head
still needs required CI to merge, and a failure returns as a task CI failure.
Spikes change no code, so their prompt asks for no checks and the variable stays
unset.

A runner too old to know `checkScope` drops it, so the variable is unset and
`scripts/check.ts` runs in full. That's safe but slow, and nothing refuses it.

Targeted checks trust required CI to report. A required check that never reports
reads as pending: the merge pass keeps polling, with no agent run and no Inbox
item, so the work waits in Ready to merge.

Reviewers still follow D26: required CI owns the gates when configured. Without
required CI, use `pnpm run check --review` and run the build without the cache.
The first review check forces Turbo execution. Once every check succeeds on a
clean tracked/untracked tree, it saves a versioned receipt with the exact HEAD,
check-run UUID and timestamp under the review worktree's ignored `.corral/checks/`.
Reviewer worktrees are retained between runs; the receipt does not enter a commit.
Moving the review to a different runner or deleting its worktree requires a fresh check.

A subsequent review check of that same clean HEAD prints which earlier check
run it reused and starts no checks. Cite that run and commit in the review
summary. A different commit, dirty tree, failed check or developer check cannot
supply a reusable review result. This is an explicit successful review-check
receipt, not a Turbo cache hit. Continue reviewing the diff and criteria;
criterion verdicts and review eligibility are unchanged. The build is separate
and is not covered by the receipt. Delete a receipt to deliberately recheck a
head (for example after a toolchain or external service change).

`scripts/check.ts` owns orchestration and receipts; `scripts/check-cpus.ts` is
shared by every Vitest config. `scripts/` is the `@corral/scripts` workspace
package, so Turbo lints, typechecks and tests it like the others; its lint also
runs `check-cycles.ts`, which fails on any import cycle except the documented
db schema one. `scripts/check.test.ts` covers
orchestration failure propagation and receipt eligibility using real subprocesses
and temporary git repositories with a recording pnpm stand-in.

Vitest 5.0.5 starts replacement isolated workers before awaiting retiring worker
processes, briefly exceeding maxWorkers in a process listing. The pnpm patch in
`patches/vitest@5.0.5.patch` holds each active pool slot until graceful teardown
and process exit finish. It preserves isolation and the existing teardown timeout.
The worker-exit regression probe delays SIGTERM in six isolated passing files
and verifies that no more than two worker processes overlap.

Docker install stages copy `patches/` before pnpm install so the pinned dependency
patches are available in production and web build images.

Plan queue tests wait for persisted `running` states with `vi.waitFor` after
sending `run.started`. Assignment delivery does not mean the server has handled
the runner's start messages; a fixed sleep can still observe queued rows on a
busy CI worker.

The check command removes inherited `NODE_ENV` before spawning gates, so a
production runner cannot select production UI libraries in tests. Agent runtime
environments also omit `NODE_ENV`, keeping dependency installs and direct test
commands independent of the runner service mode. The Git origin push guard is
still inherited: deployment tests push directly to their temporary bare repo's
path, never by clearing the guard or changing the real origin's configuration.
The runner's `agent-env.test.ts` proves named-origin pushes fail while a local fixture push works.

The task review-state retry case waits for the Inbox fallback to persist before
closing its database. Retry publishes an `delivery.updated` arrival whose Inbox
preparation runs asynchronously; closing PGlite during that query can hang
inside its WASM protocol handler. Wait for the durable result, not a fixed sleep.
