# Shared Turbo cache

Turbo's local cache would otherwise live in each worktree's `.turbo/cache`, so
every new task started cold and ran lint, typecheck and build again for
packages it never touched. The runner instead gives every agent process
`TURBO_CACHE_DIR=<dataDir>/turbo-cache/<projectId>` (`agentEnv` in
`apps/runner/src/stable/agent-process.ts`, path from `turboCachePath` in `layout.ts`).

- **Where it lives.** One folder per project under the runner's data dir, which
  is the runner's Docker volume, so it survives container rebuilds. Keyed by
  project id, so one project's entries never replay in another, even two
  projects on the same repository. Global PM sessions have no project and get
  no variable. A project that doesn't use Turbo ignores it.
- **Operator override.** If the runner's own environment sets
  `TURBO_CACHE_DIR`, agents get that value unchanged, and every project shares
  it. The sweep only prunes `<dataDir>/turbo-cache/`, never an operator's folder.
- **Reviews.** `pnpm run check --review` sets `TURBO_FORCE=1`, so a review runs
  every task and reads nothing from the cache (D26). It still writes entries.
- **Tests** are `cache: false` in `turbo.json` and stay uncached
  ([test-exit-status.md](test-exit-status.md)).

## What invalidates an entry

Packages import each other's TypeScript source, so a change in one can break
lint, typecheck or build in a package that depends on it. Turbo only hashes a
task's own package unless the task depends on something, so `turbo.json` has a
`transit` task (`dependsOn: ["^transit"]`, no script in any package) that
`lint`, `typecheck` and `build` depend on. It does nothing, but its hash covers
every workspace dependency, so their entries miss when a dependency changes.
Don't remove it: without it a cached success replays over a type error.

## In CI

CI's `static` job ([bounded-checks.md](bounded-checks.md)) keeps Turbo's cache,
`.turbo/cache`, between runs with `actions/cache`, so lint, typecheck and build
replay for packages a push didn't touch (`cache hit, replaying logs` in the
job's log). `@corral/scripts#lint` and tests are `cache: false` and always run.

- **Key.** `turbo-<os>-<lockfile hash>-<sha>`: each run saves under its own
  commit, and restores the newest entry with the same OS and lockfile. Turbo's
  own hashes decide what replays, so an old entry is only ever slower, never wrong.
- **Scope.** GitHub lets a run read caches from its own branch and from main,
  nothing else. `ci.yml` doesn't run on main, so `.github/workflows/turbo-cache.yml`
  does: on each push to main it runs the three tasks cold and saves the result.
  A new branch's first push restores that; later pushes restore the branch's own.
- **Growth.** A branch's entry holds what it restored plus what it ran, so it
  grows with each push. The main run restores nothing, so every merge starts
  over. GitHub drops caches unused for 7 days and the oldest past 10 GB.
- **A lockfile change** starts cold: nearly every hash changes with it anyway.
- **Clearing it.** Delete the `turbo-` caches in the repository's Actions
  caches page (or `gh cache delete --all`).

## Pruning

This is the runner's cache; GitHub evicts CI's. Turbo never evicts local entries. Every `sweep_worktrees` job also runs
`pruneTurboCaches` (`sweep.ts`). An entry is a task hash's files
(`<hash>.tar.zst`, `<hash>-meta.json`, `<hash>-manifest.json`); its last use is the newest atime or
mtime of those files. Per project folder:

1. Entries unused for more than 7 days (`TURBO_CACHE_MAX_AGE_MS`) are deleted.
2. Then the oldest entries go until the folder is under 5 GiB
   (`TURBO_CACHE_MAX_BYTES`).

A project with any run on this runner (assigned and not yet forgotten) is
skipped entirely, since its agent may be reading or writing entries; the next
sweep catches up. A runner too old to pass which projects are running prunes
nothing. On a volume mounted `noatime`, cache hits don't refresh atime, so
"last used" falls back to when the entry was written.

## Clearing it

Delete the folder: `rm -rf <dataDir>/turbo-cache/<projectId>` for one project,
or `<dataDir>/turbo-cache` for all of them. Turbo recreates it on the next run.
Do it while the project has no runs, or a running check just misses the cache.
