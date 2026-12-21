# Design catalog builds on Stable

A runner with the `design` role registers `apps.design` in Stable's hello.
Its `toolContract` is `DESIGN_CONTRACT` from
`@corral/contracts/design-contract`. Stable compares it with Design's hash
before placement. Other runners omit the capability.

Design sends `job.request` inside the `design` app envelope. A
`catalog_build` names the build ID, repository, commit SHA, declaration
and timeout in seconds. See `packages/shared/contracts/src/design-runner.ts`
for both message schemas. Design accounts for one slot at placement. The
runner reports one active run in hello and heartbeats, using the build ID
as `runId` and zero for `leaseEpoch`. The checkout is detached and the
build neither leases nor pushes a branch.

The runner creates a fresh `worktrees/catalog-<uuid>` at the requested
commit. For a Node project missing dependencies it runs
`pnpm install --frozen-lockfile` before the declared shell command.
Each command has the supplied time limit. The runner removes the checkout
before reporting, including on shutdown. The sweep removes abandoned
catalog checkouts and skips live ones.

The response is one `job.result` with the same kind and build ID.
On success, `build.bundle.dataBase64` contains a single tar rooted at the
declared folder. Factory and Design share the root `index.html`, symlink
and size checks. On failure, `build.error` describes the failure and the
bundle is absent. Both outcomes carry the last 16,384 characters of combined
stdout and stderr in `build.log`. Design validates the manifest and decides
whether the build is still current. A disconnected runner retains unsent
results in memory until it reconnects.
