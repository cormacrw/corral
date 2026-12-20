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

`.github/workflows/ci.yml` runs as jobs that start together, each on its own
4 vCPU runner, so a run takes as long as its slowest job:

| Job | Runs | Postgres service |
|---|---|---|
| `static` | Lint, typecheck and build from the Turbo cache ([turbo-cache.md](turbo-cache.md)), and the two migration checks | No |
| `test-factory (1/4)` to `(4/4)` | `vitest run --shard=<n>/4` in `apps/factory-svc` | Yes, one per shard |
| `test-db` | The exit-status probes, then `@corral/db`'s tests through the root `pnpm run test --filter=@corral/db --continue` | Yes |
| `test-rest` | Every other package's tests through the root `pnpm run test --filter='!@corral/factory-svc' --filter='!@corral/db' --continue`, still one package at a time | No |
| `ci` | Nothing but the others' results | No |

- **`ci` is the required check.** It needs the other jobs, runs `if: always()`
  and fails unless each of them succeeded, so a failed, cancelled or skipped job
  turns it red. Without `always()` it would be skipped when a job fails, and
  GitHub counts a skipped required check as passing. Add a new job to its
  `needs`, or nothing gates on it.
- **Shards.** Vitest shards by file path, not duration, and every file lands in
  exactly one shard, so a shard is as slow as its slowest file. The shards don't
  stop each other (`fail-fast: false`), and `test-db` and `test-rest` pass Turbo `--continue`
  so a failing package doesn't stop the ones after it: one CI fix sees every failure. To change
  the count, change the matrix and both `/4`s.
- **`test-db` is separate** because `@corral/db` is the slowest package outside
  factory-svc (about 43s) and the only other one whose tests use real Postgres.
  In one job with the rest, that job ran about a minute longer than the slowest
  shard and set the run time. The exit-status probes run there too. A new
  package whose tests read `CORRAL_DATABASE_URL` belongs in `test-db`, or its
  Postgres cases are skipped in CI.
- **Each shard is its own machine**, so each builds `corral_template_<key>` in
  its own Postgres and its own PGlite snapshot ([postgres-tests.md](postgres-tests.md)).
  The snapshot takes about 6s to build and is a 43 MB file, so caching it
  between runs wouldn't pay for its restore.
- **`CORRAL_CHECK_CPUS: 4`** in every test job. A shard is the only Vitest
  process on its runner; `test-db` and `test-rest` run one package at a time.
- `.github/actions/setup` is the pnpm, Node and install steps every job shares.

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
