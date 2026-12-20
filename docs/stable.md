# Stable: the runner network

Stable is the network of machines that run agents for every app in this repo (D34). Factory, the software factory, is the first app on it; Reins and Library (the documentation store, D38) are on it too. This page covers operating it and building an app on it. How it works inside is in [architecture.md](architecture.md#appsstable-and-packagesstable-the-runner-network-d34).

## Adding a machine

1. On the home server, set `CORRAL_STABLE_JOIN_URL` in `.env` once: the URL other machines dial, which is the home server's tailnet name and the runner port (`http://home-server.example.ts.net:4200`). Bind `CORRAL_RUNNER_BIND_ADDRESS` to its Tailscale address. Both are covered in [runner-wsl2.md](runner-wsl2.md#prepare-the-home-server).
2. In Corral, open **Stable → Add machine**, optionally name it, and copy the command it shows. The token in it works once, for an hour.
3. On the new machine, which needs Docker with Compose, git and Tailscale, run that command. A fresh machine uses the clone-and-join line; one with a checkout already uses `scripts/deploy/join.sh …` on its own. The script:
   - writes `deploy/runner/.env`, taking the git author from the machine's git config
   - builds and starts the runner container
   - waits for it to join, then prints the sign-in commands (`claude`, `codex`, `agy`, `gh`)
   - installs the [macOS updater](runner-macos.md) when jq and Python 3 are available, or prints timer setup instructions on Linux
4. Sign in to the CLIs and gh in the container as printed. The machine shows in **Stable → Machines** as soon as it joins, and its runtimes appear once the CLIs are signed in.

On its first connect the runner swaps the join token for its own credential, kept in its data volume as `stable-credential` (mode 600). Stable stores only a hash. Don't run `down -v`: that deletes the credential along with the worktrees and logins, and the machine would need adding again.

`--roles` and `--slots` on `join.sh` set what the machine takes, for example `--roles developer,reviewer,design`. Without them it takes every role, with slots derived from its CPU and memory.

## Inspecting and pausing a machine

**Stable → Machines** shows each machine as a card: a status light (green when ready, amber when paused, draining, behind or needing an update, grey when offline, pulsing while it runs work), a pip per slot filled for those in use, gauges for memory, disk and 1-minute load against its CPUs while it's online, its signed-in CLIs, roles and commit. The whole card opens the machine. Open one for its host, slot use by app, version, CLI logins and Factory runs. The runner reports CLI versions and sign-in state without sending credentials. Machines on the same protocol that predate these fields can still work. Update them to see host and login details.

**Pause** lets work finish and prevents new assignments across Factory, Chat and Library. The confirmation lists roles losing their last machine. Setup and cleanup still work, and you can update a paused machine. **Resume** allows placement again when the machine is online and ready. Stable keeps pauses by machine ID in its database across updates and restarts, including for private-network runners. Juno can request either change by machine name with a confirmation card.

## Updating and removing machines

- **Update** on a machine drains it: it finishes what it's running, takes nothing new, and the host updater ([Linux/WSL timer](runner-wsl2.md#enable-the-host-updater) or [macOS LaunchAgent](runner-macos.md)) rebuilds it at Stable's commit. A machine whose code for an app differs from that app's drains on its own.
- **Forget** removes an offline machine and revokes its credential. To use the machine again, add it again.
- Runners can still share `CORRAL_RUNNER_TOKEN` instead of joining (D25). The home server's own runner uses the private Docker network, which needs neither when no shared token is set.

## Configuration

| Service | Variable | Meaning |
|---|---|---|
| `stable` | `CORRAL_STABLE_APP_TOKEN` | Required. Apps attach to Stable with it. |
| `stable` | `CORRAL_RUNNER_TOKEN` | Optional shared runner token (D25). |
| `stable` | `CORRAL_RUNNER_LISTEN` | `host:port` of the runner-only listener for other machines. |
| `stable` | `CORRAL_STABLE_JOIN_URL` | What **Add machine** tells new machines to dial. |
| `stable` | `CORRAL_STABLE_HOST`, `CORRAL_STABLE_PORT`, `CORRAL_STABLE_DATA_DIR` | Internal listener (default port 4300) and where `machines.json` lives. |
| `server` (and any app) | `CORRAL_STABLE_URL`, `CORRAL_STABLE_APP_TOKEN` | Attach to Stable. Unset: the Factory server runs Stable inside itself, as tests and the demo do. |
| `runner` | `CORRAL_STABLE_URL` | Stable's address (`CORRAL_SERVER_URL` still works). |
| `runner` | `CORRAL_JOIN_TOKEN` | A join token, used once. |

## Building an app on Stable

An app is three pieces that know about each other, and nothing in Stable needs to change for them.

1. **Its runner code**, a package such as `packages/docs-runner`, built on `apps/runner/src/stable`:

   ```ts
   export async function startDocs(connection: StableConnection, config: StableRunnerConfig, runtimes: Runtimes) {
     const channel = connection.add({
       app: 'docs',
       // A hash of everything the app's server and this code must agree on.
       // A runner with another hash gets no work from the app until it updates.
       toolContract: DOCS_CONTRACT,
       activeRuns: () => [...],              // its work in flight, for reconciliation
       onMessage: (message) => { ... },      // only the app's own messages, unvalidated
       onWelcome: () => { ... },             // replay anything kept while disconnected
     })
     // channel.send(message) returns false when it can't be sent now
     // runtimes.get('claude-code') runs an agent
   }
   ```

   Add one `await startDocs(connection, config, runtimes)` to `apps/runner/src/main.ts`, with the code in `apps/runner/src/docs/`.
2. **Its server**, which attaches with `StableAppClient` from `@corral/stable/client`, passing an `AppPeer`. The peer hears `runnerConnected` (reconcile the runs that runner says it has, then resolve), `runnerHeartbeat`, `runnerDisconnected`, `message` and `status`. The client's `send(runnerId, message)` reaches the runner code, and `setInUse(counts)` reports the app's live runs per runner so other apps see the slots taken. Factory's `apps/factory-svc/src/runner-hub.ts` is the worked example: setup-job requests with timeouts, ordered run traffic, and placement on `slots - slotsInUseElsewhere`. The app owns its own database (D8, D34).
3. **Its web layer**, `apps/docs-ui`, registering itself in the module rail (`.corral/wiki/frontend-structure.md`).
4. **Its tools for agents** (D35, D37), with `@corral/app-tools`: `defineTool({ name: 'docs_search', description, input: z.object(…), confirm: 'never', toolset: 'docs.read', run })`, served at `/api/agent-tools` by `appToolRoutes('docs', tools, appToken)`. Register them with Stable through the app's link, `client.registerTools({ url: 'http://docs:4500', catalogueHash: catalogueHash('docs', tools) })`, and Juno is offered them with every turn ([mcp.md](mcp.md)); `confirm: 'always'` tools become confirm cards, and a `confirm: 'maybe'` tool's `card` decides per call (a change that lowers a gate, say). A card carries the tool's opaque `prepared` back on Confirm, so the tool can refuse when its target has changed; the rules are at the top of `packages/backend/app-tools/src/index.ts`. Factory publishes its own PM tools this way too (`apps/factory-svc/src/factory-tools.ts`, D36).
5. **Its tables** in its own schema of the Corral database: `docs.table(...)` from a new `pgSchema('docs')` in `packages/backend/db/src/schema/schemas.ts`, and a migration.

Leases, fencing and anything else about what the work means stay in the app. Stable only knows runner IDs, apps' names and contract hashes, and opaque messages.
