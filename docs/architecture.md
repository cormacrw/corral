# Architecture

How the Corral POC is structured. Implements D7 and D34 in [decisions.md](decisions.md), and builds on D1 (local-only POC, hosting next), D2 and D18 (the user's own `claude` and `codex` CLIs) and D12 (deployed as Docker containers on the user's server).

## Processes

Four processes, and a fifth to come. Factory (the software factory, `apps/factory-svc`) is one app on **Stable**, the runner network (D34); **Reins** (`apps/reins-svc`, D36), the agent you talk to, is another. Reins runs inside the Factory server unless `CORRAL_REINS_URL` names a standalone `apps/reins-svc` (port 4400); `pnpm dev` and the deployment embed it until step 6 of [reins.md](reins.md). **Library** (`apps/library-svc`, D38), the living documentation store, runs inside the Factory server unless `CORRAL_LIBRARY_URL` names a standalone `apps/library-svc` (port 4600); its librarian's turns and GitHub reads go through the runner's agent capability for app `library`. The **MCP gateway** (`apps/mcp-svc`, port 4500, D37) serves every app's tools to agents outside Corral; it attaches to Stable only for the tool registry, with no runner code, and the Factory server serves `/mcp` itself when `CORRAL_MCP_GATEWAY_URL` is unset (tests, the demo). Later apps such as the documentation store add a server of their own that attaches to Stable the same way. In development `pnpm dev` starts them all; when deployed, each runs in its own container (see [Deployment](#deployment-d12)).

```
┌──────────────┐ HTTP + SSE  ┌──────────────────────┐  /apps WebSocket   ┌──────────────┐  WebSocket (runner dials out) ┌─────────────────────┐
│   apps/web-ui   │ ──────────▶ │     apps/factory-svc      │ ─────────────────▶ │ apps/stable-svc  │ ◀──────────────────────────── │     apps/runner     │
│ Nuxt shell + │             │ Factory control      │                    │ runner hub:  │                               │ stable-runner core  │
│ module layers│ ──────────▶ │ plane: API · sched-  │  (later: Docs      │ identity ·   │                               │ + factory-runner    │
└──────────────┘ /api/stable │ uler · orchestrator ·│   server, same     │ enrollment · │                               │ (+ other apps'      │
                             │ GitHub · DB          │   link)            │ drain/update │                               │  runner code)       │
                             └──────────────────────┘                    └──────────────┘                               └─────────────────────┘
```

### `apps/stable-svc` and `packages/backend/stable`: the runner network (D34)

- `packages/backend/stable` is the network: the runner ⇄ Stable protocol (`protocol.ts`), `StableHub` (every runner connection, apps attached to it, drain and update state), `Enrollment` (join tokens and hashed machine credentials, `machines.json`), the HTTP and WebSocket routes (`http.ts`: `/runner`, `/runner/version`, `/apps`, `/api/stable/**`) and `StableAppClient`, an app's link to a standalone service (`client.ts`). `./status` and `./runtimes` are free of zod and Node, for the web app.
- `apps/stable-svc` is the standalone service: an internal listener (runners on the Docker network, apps' `/apps` sockets, `/api/stable`) and an optional runner-only listener for other machines (D25). It drops runners silent for three heartbeats.
- **Envelopes.** A runner's hello lists each app it has code for, with that app's contract hash and the app's active runs; heartbeats list active runs per app. Everything else an app says to its runner code, and back, is `{ type: 'app', app, message }`, which Stable routes without reading. An app that is restarting misses nothing: Stable holds what its runners said (up to 64 MiB) and hands it over, oldest first, before it reconciles the app's runners.
- **Reconciliation.** On a runner's hello Stable asks every attached app to reconcile the runs that runner says it has (`runner.connected` ⇢ `runner.reconciled`, 30 s at most) before it welcomes the runner, so no app sends it work its snapshot didn't include. An app that attaches later reconciles every online runner then, and takes no work to one until it has.
- **Slots** are the machine's. Each app reports its own live runs per runner (`in-use`); Stable adds them up, and each app sees `slotsInUseElsewhere` and places onto what's left.
- **Embedded.** Without `CORRAL_STABLE_URL` the Factory server creates a `StableHub` itself and mounts Stable's routes, so tests (`FakeRunner` speaks the Stable protocol) and the demo need nothing else.

### `apps/reins-svc` and `apps/reins-svc`: the agent app (D36)

- `apps/reins-svc` is the Reins server as a library: its routes (`/api/reins/**` for the web app, `/api/reins/app/**` for other apps with the app token), conversations and messages (`conversations.ts`, `state.ts`), Juno's turns as a Stable app peer (`turns.ts`, attached as app `reins` with the agent capability's contract), its own tools and every app's through `AppToolbox` (`tools.ts`), and confirm cards (`actions.ts`). `apps/reins-svc` runs it standalone; otherwise the Factory server builds one in `services.ts`, mounts its routes, attaches it to the embedded `StableHub` (or its own `StableAppClient` when Stable is standalone) and publishes its events on Factory's bus, so `GET /api/events` carries `plan.session`, `plan.message` and turns' `run.events`.
- **Turns.** A message queues a turn (`reins.turns`, `queued` with its prompts), placed on a runner taking role `pm` with the runtime and a free slot (its slots less `slotsInUseElsewhere` less Reins' own live turns, reported with `setInUse`), the conversation's last runner first. `agent.start` carries the prompt, the saved-conversation fallback, the system prompt Reins builds, `warm: { key: conversationId, idleSeconds: CORRAL_PM_WARM_SECONDS }`, a read-only `checkout` of the project's default branch or `scratch`, and the tools. What the runner says is fenced by turn and epoch; events are stored on the turn; `agent.ended` saves the last message as the reply or the failure as an error. Hello and heartbeats reconcile live turns as Factory's lease-reconcile does for runs, and a turn whose lease (renewed by heartbeats) lapses ends. Titles come from the agent capability's `ask` job.
- **Tools and cards.** Reins' own: `ask_question`, `start_thread`, `list_threads`, `read_thread`, `message_thread`, `close_thread`. Everything else is an app's (Factory's `/api/agent-tools`, in process when embedded; Stable's; every app in Stable's registry, D37). A call that comes back `confirm` becomes a card: `pendingAction { app, tool, input, summary, prepared }`; Confirm calls the tool again with `confirmed: true` and the same `prepared`.
- **Factory's side** (`FactoryLink`, in process or `/api/reins-link/**`): a conversation's plans, whether it may close and its Drafts discarded, approving and discarding a plan, and the recovery questions and answers. Factory asks Reins (`ReinsLink`) to start a conversation (recovery triage, a design's build) with an id derived from what it's about, and tells it when approving a plan closed one.

### `apps/web-ui`: Nuxt + shadcn-nuxt

- UI only. **No business logic in Nuxt server routes.**
- `ssr: false` for now; everything shown is live data from the server.
- Nuxt `routeRules` proxy `/api/**` to `apps/factory-svc` (no CORS).
- Server data lives in TanStack Query, in `app/queries/`, the only code that may use the API client (lint enforces it). Live updates arrive over SSE from the server: `app/queries/stream.ts` holds that one connection and its status, and `app/queries/live.ts` writes events into the cache or invalidates what they affect, so pages read queries and never listen to the stream. A page with a persistent part and a changing part uses a parent route and a child route, not a stable key on one large page. See the `query-layer` and `stable-page-keys` wiki pages in `.corral/wiki/`.
- Task leases include the holding run’s `agentId`; working indicators, run links and agent filters use that identity. Unleased tasks use the latest run’s agent for the column’s role, or no agent until one claims the task.
- Plan renders sessions through `PlanConversation`. The Inbox reuses its question card, composer, approval actions and plan flyout (via its `inbox` prop) for Plan threads (D11). Inbox actions hold the list and selection until the mutation completes, then advance to the item at the same position in the refetched list.
- The one exception is `pnpm --filter web prototype` (D20): a static build of the same app on fixtures from `app/prototype/`, with no server, API or SSE. How to use it is in `.corral/agents/designer.md`.
- Types come from `packages/shared/contracts`: the web app's one `api` object (`apps/factory-ui/app/queries/api.ts`) types its inputs and outputs from the contracts. It doesn't use Hono's `hc` client, which would make the Nuxt typecheck compile the server's source.
- Theme: `app/assets/css/theme.css` (tokens) and `dark-neutrals.css` (the dark palette picker). Layers, from the bottom: `components/ui` (stock shadcn-vue, never edited), `components/app` (the `App*` composites everything else uses), `components/shared`, and `features/<name>` (components, composables, utils). Pages only handle the route. See `.corral/wiki/frontend-structure.md`.

### `apps/factory-svc`: control plane

- Hono on Node.
- Owns task state, locks/leases, role permissions, merge eligibility, the scheduler, the merge orchestrator, and the GitHub API client.
- **The only process that opens the database.** The web app and runner never touch it directly.
- **Exactly one instance.** The scheduler and orchestrator are long-running loops inside this process. That's the reason it isn't folded into Nuxt's Nitro server: the web layer should be free to scale or redeploy on its own.
- Serves the HTTP API (for web), SSE (to web), and the internal `/runner` WebSocket endpoint. An optional separate runner-only listener serves `/runner` and the authenticated, read-only `/runner/version` release metadata route, and returns 404 for other paths, including `/api/**` (D25). Both endpoints authenticate before registering a runner when a shared token is configured.
- Project thumbnails: `PUT /api/projects/:slug/thumbnail` accepts one multipart `file`, PNG/JPEG/WebP/GIF with matching signature, at most 2 MiB. The existing `thumbnailBlob` stores its content hash; no image metadata migration is needed. `GET` infers the raster content type from the same signatures, sends `nosniff` and `private, no-cache`, and rejects stale `v` hashes. Project and inbox summaries expose nullable `thumbnailUrl` with a short hash query. `DELETE` clears the pointer while preserving the colour; upload and removal audit and broadcast `project.updated`. Blobs remain immutable and may be shared, so removal does not delete their bytes.
- Inbox Needs you is one list, newest first by `at`: when a task entered its current status (its latest `task.transition` into it, else `updatedAt`), or when a Plan thread started waiting. Factory's `/api/inbox` lists its own items; Reins' `GET /api/reins/attention` lists the Plan threads, which the web merges in (D36). Plan threads include only open sessions with a pending question, a proposed plan or a last turn that failed. Each carries a nullable question (text, recommendation, options), plan summary (id, version, title, summary, deliveryCount, taskCount) and failure (the turn's error), rather than a last-message body. The Needs you count is the list's length; unread replies stay in Plan, and informational items such as release notes aren't listed (D33).

### Runner connections and ownership

Stable keeps connections keyed by runner ID; Factory's `RunnerHub` (`apps/factory-svc/src/runner-hub.ts`) is Factory's view of them through its app session, with the same interface whether Stable is embedded or linked. A connection becomes available for dispatch after its hello snapshot is reconciled. Different IDs coexist; a reconnect replaces only that ID's socket and rejects only its pending setup jobs. Each dispatched run records its nullable `runnerId` before assignment; historical rows remain null. Stops, messages, lease-expiry stops and run traffic are scoped to that owner. Reconnect reconciliation interrupts only that runner's missing runs, and heartbeats renew only its leases.

A run's `run.started`, `run.events` and `run.ended` go through a per-run ordered outbox on the runner. Whatever the socket can't take waits there and is replayed after the next `welcome`, and the run stays in `hello` and heartbeats until `run.ended` has been handed to an open, hello'd socket, so a dropped connection doesn't turn a run's real exit into "interrupted". The outbox holds 16 MiB per run; past that the oldest events go, with a transcript note saying how many. It lives in memory, so a runner restart loses it. There's no ack: what a half-dead socket accepted is lost, and the runner closes a socket after two heartbeats with nothing back from the server. A run the server has already ended may report `run.ended` late, which only adds its last activity, WIP commit and timings.

A `sweep_worktrees` setup job removes every folder under `worktrees/` whose task or Plan session isn't in the job's keep list, through its bare clone (or `rm -rf` for a folder no clone knows). Developer worktrees and orphans with uncommitted changes stay and are returned in `kept`, review and PM worktrees are force-removed, the checkout of a PM turn running on that runner is never touched, and names that aren't `<uuid>`, `<uuid>-review`, `delivery-<uuid>`, `delivery-<uuid>-review` or `pm-<uuid>-<uuid>` are left alone. The same job removes a Plan session's `scratch/pm-<projectId>-<planSessionId>/` once the session is off the keep list and no turn is running, and any `scratch/<runId>/` or `spool/<runId>.jsonl` of a run this runner no longer has, which is what a crash leaves. These aren't listed in `removed`.

The server broadcasts that job to every online runner each time a runner connects and then hourly, and skips it with none online (`apps/factory-svc/src/worktree-sweep.ts`). The keep list is every task that isn't merged or deleted, every task whose PR hasn't merged, plus every Plan session with a PM turn active or `updatedAt` within `PM_WORKTREE_TTL` (24 hours). Each sweep is one `worktrees.swept` audit entry with `removed` and `kept`, and it posts no task comments. This also retries a `cleanup_worktrees` from a merge or deletion that found no runner online.

Setup jobs use the online runner connected longest. Worktree cleanup is broadcast to every online runner. With any runner online, dispatch and setup remain available; with none online, setup returns `503 runner_offline` and PM turns wait. `GET /api/status` includes `runners`, and `/api/runner` and `runner.status` SSE include the same list (`id`, `name`, `online`, `connectedAt`, `lastHeartbeatAt`) alongside aggregate compatibility fields. Disconnected runners remain listed as offline until server restart. Settings shows each known runner.

### Runner capacity, runtimes and roles

Each runner says in its `hello` what it takes, and Factory routes every run by it. Slots are the whole machine's, shared with other apps on Stable:

| Env var (runner) | Default | Meaning |
|---|---|---|
| `CORRAL_RUNNER_SLOTS` | derived | Most agent runs (developer, reviewer, design and PM turns) the machine runs at once. A whole number of at least 1. |
| `CORRAL_SLOT_CPUS` | `2` | CPU budget per slot; positive number, including fractional CPUs. |
| `CORRAL_SLOT_MEMORY` | `2.5g` | Memory budget per slot; positive bytes or binary `k`, `m`, `g`, `t` units (optional `b`, case insensitive). |
| `CORRAL_RUNNER_ROLES` | `pm,developer,reviewer,design` | Comma-separated roles it takes. `design` places a designer run on a design task (D23); a runner without it never gets one, and one without `pm` never gets a Plan turn. |

The runner advertises `claude-code`, `codex` and/or `antigravity` for each CLI that is installed and signed in. It checks on connect, every minute while connected and whenever Settings requests `detect_clis`. A changed set goes to Stable immediately as `runner.capacity`. A definite sign-out or two consecutive inconclusive checks remove a runtime from new placements. Runs already started keep their leases. Settings (desktop) and `GET /api/status` show each runner's `slots`, `runtimes` and `roles`.

- **Placement.** A run goes only to an online runner that takes its role, has its runtime and has a free slot: its live runs (any active state, owned by that runner) plus the slots other apps hold there (`slotsInUseElsewhere`) are fewer than its slots. Among those, the one with the most free slots wins, then the one connected longest. Agent concurrency (`agents.concurrency`) still caps each agent across all runners. Claims pick the runner inside the claim transaction: a task no runner can take now is skipped without a lease and stays in its column, and the next pass (a run ending, a runner connecting, the 15 s tick) picks it up. A held PM turn keeps its job and stays `queued`. Picking and recording a runner happen one at a time in the server, so claims and PM turns can't both take a last slot.
- **Affinity.** An authoring run (developer for builds, designer for designs) on a task with an earlier run in the same role by the same agent that started a session goes to that run's runner while it's online, waiting for its slot if it's full: the worktree and agent session live there. It resumes that session with only what's new (the feedback since; designs use the design revision prompt), with the full prompt as `fallbackPrompt`. If that runner is offline, the run goes to another runner as a fresh session on the full prompt, its worktree started from the pushed branch. The transcript's first line says which: "Resuming the agent session of run #N on runner X", or "Run #N ran on runner X, which is offline: starting a fresh session on runner Y from the pushed branch …". The developer's one resume to report happens inside the same run, so on the same runner. Reviewers have no affinity.
- **Cold revisions.** A developer revision resumes its session only if the previous run ended under about 55 minutes ago, while its prompt cache lives. Otherwise it starts fresh on the same runner with the full prompt, the feedback and a size-capped branch diff. Rebase-only rounds and designer revisions keep their session (`.corral/wiki/session-resumes.md`).
- **Reins conversations.** Reins places its own turns the same way (D36): a turn goes to the runner of the conversation's latest placed turn while that runner is online (its warm process and session files are there), waiting for its slot if needed. If it's gone, the turn cold-starts on another runner that takes `pm` with a fresh session from the `fallbackPrompt` (the saved conversation), and its transcript says so.

### Runner updates (COR-187, COR-188)

Stable owns drain and updates (D34): `commit` comparisons are against Stable's build, `POST /api/stable/runners/:runnerId/update` is the Stable module's update button, and Factory's `POST /api/runners/:runnerId/update` asks Stable for the same. Stable protocol 6 carries the app envelopes and per-app contracts; a runner on protocol 5 or older is refused at hello with close 4000 and updates as below. Before Stable, protocol 4 added global PM jobs (`projectId: null`, no repository checkout). Protocol 5 requires `toolContract` in hello and drops the capability flags: every runner on it takes PR-free runs, integration and rebase jobs and fix runs. Older runners must update before connecting. The hello fields introduced in protocol 3 report `commit` (`CORRAL_BUILD_SHA`, baked into both images using the build argument), `autoUpdate`, `draining` and `updateRequested`. Welcome returns the server commit and drain state; a protocol refusal closes with code 4000 and JSON `{protocol, commit}` so even a refused runner can compare versions. Different commits mean `behind`, regardless of ancestry. Development defaults to `development`.

`POST /api/runners/:runnerId/update` sets `draining` and `updateRequested` and sends `runner.drain`. Draining runners stay online for current run traffic, but no new runs are dispatched there; affinity can move to another eligible runner. Setup jobs prefer a runner that is not draining, falling back to a draining one when necessary. Cleanup still reaches all online runners. A behind runner with `CORRAL_RUNNER_AUTO_UPDATE=true` drains automatically at hello, before dispatch can start. Without it, being behind does not stop work, unless the runner's agent tool contract differs: a runner whose hello `toolContract` isn't the server's `AGENT_TOOL_CONTRACT` gets no new runs and no integration or rebase jobs, and is drained whatever its flag says, so the host updater picks it up. A failed update, or none attempted, shows in Needs you (COR-435).

The runner atomically replaces `<dataDir>/update-status.json` at startup, on connection and protocol refusal, on drain and on run changes. It contains `commit`, `serverCommit` (null until known), `behind`, `draining`, `updateRequested`, `activeRunCount` and `idle` (zero active runs). The host updater reads this file; there is no updater port. Drain survives socket reconnects in the same process. A restarted process starts clear, so a runner restarted on the server commit takes work again. `GET /api/status` and runner status events include both commits and all three flags for every runner.

The WSL host runs `scripts/deploy/runner-update.sh` from a systemd timer. It reads
that status from the Docker data mount as advisory drain/liveness information.
It obtains the target independently from authenticated `/runner/version`, using
Docker's host-owned container URL/token configuration, fetches only `origin/main`,
and requires the target to be in that reviewed history before checking out any
Dockerfile, Compose or updater code. It checks the running image commit through
Docker configuration rather than the writable status file, and builds
locally while the old container runs, then replaces only an idle, draining runner.
No image registry or Docker socket mount is involved. Host feedback is atomically
written to `updater-result.json` (target, state, error, attempt) through exclusive
random temporary files and dirfd-relative rename. Every mount-path component is
opened without following symlinks, and the directory handle stays pinned during
writes/chmods/rename even if a task is concurrently replaced; the runner polls it and
sends `runner.update-status` with active count, drain/request flags and build/error
state. Build failures release the drain on the old process. Settings shows these
states and requests updates through the existing runner update endpoint.

### `apps/runner`: runner daemon

- Node/TypeScript. `apps/runner/src/main.ts` only composes: `apps/runner/src/stable` (the `StableConnection` to Stable, identity, credential, update status, resources, the `AgentRuntime` adapters and the pinned skills) and each app's runner package as a capability (`connection.add({ app, toolContract, activeRuns, onMessage })`). Factory's is `startFactory` in `apps/runner/src/factory`: the run manager, workspaces, integration, sweep, per-run MCP tools and setup jobs, everything below. Another app's runner code is one more package and one more call there.
- It dials Stable with, in order, its machine credential (`<dataDir>/stable-credential`), a join token (`CORRAL_JOIN_TOKEN`) or the shared token. `CORRAL_STABLE_URL` names Stable; `CORRAL_SERVER_URL` still works for runners set up before Stable.
- The only process that touches the filesystem, git and the agent CLIs.
- **Connects outbound** to the server over WebSocket, whether on localhost, over the Docker network (D12), or to a hosted server behind NAT. Moving between these should be a URL and auth change only (D1).
- Creates worktrees, spawns agents through `AgentRuntime` adapters picked by the job's `runtime` id (`apps/runner/src/stable/agent-runtime.ts`; Claude Code `claude-code`, Codex `codex` and Antigravity `antigravity`, D18, see [agent-runtime-and-auth.md](agent-runtime-and-auth.md); an unknown id ends the run with an `error` exit), streams events, sends heartbeats, reports outcomes.
- **Project brief.** Before starting any PM, developer or reviewer, the runner uses the same brief builder to include the first nonempty `CORRAL.md`, `.corral/CORRAL.md` or `CLAUDE.md` and a sorted wiki file list. The brief always reports whether `.corral/wiki/` exists and whether `node_modules` is installed in that run's worktree, including when no brief file exists. Agents open individual wiki pages only when needed.
- **Per-run MCP server for agent tools.** Each spawned agent gets an MCP server from the runner, exposing tools such as reading the task, posting a comment, attaching evidence and reporting an outcome. The runner forwards each call to the server with that run's lease/fencing token attached. Agents never hold server credentials, every call is fenced automatically, and the tools are the same whatever agent CLI is used. See [stale-runners-and-fencing.md](stale-runners-and-fencing.md).
- **Codex runtime.** The `codex` adapter (`apps/runner/src/stable/codex.ts`) runs `codex exec --json --dangerously-bypass-approvals-and-sandbox` in the worktree (`codex exec resume … <session>` to resume), with the prompt on stdin (`-`) because Linux limits one argument to 128 KiB, the run's MCP servers passed as `-c mcp_servers.<name>.*`, `--model` when the job has one, and the role instructions and runner notes as `-c developer_instructions=…`. Codex reads `AGENTS.md` itself; when a repo has none, the contents of its `CLAUDE.md`, `CORRAL.md` and `.corral/CORRAL.md` are added to those instructions. `codex-json.ts` turns its JSONL into the same `RunEvent`s as Claude's stream-json, and a usage-limit error into `rate_limited` with the reset time Codex prints (D3). It uses the same agent environment and the login in `~/.codex`; Corral never touches an OpenAI key (D2). Codex has no streaming session, so its PM turns are never kept warm: each follow-up is a one-shot resume.
- **Antigravity runtime.** The `antigravity` adapter (`apps/runner/src/stable/antigravity.ts`) runs `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions --add-dir <scratch>` in the worktree, writing the prompt as one stream-json message on stdin and closing it, so the 128 KiB argument limit never applies (`--conversation <id>` to resume, `--model` when the job has one). `agy` has no flag for a system prompt or a run's own MCP servers, so `prepare` writes the role instructions and runner notes to `<scratch>/AGENTS.md` and the MCP servers to `<scratch>/.agents/mcp_config.json`, which `agy` reads from every workspace folder; nothing goes into the checkout or `agy`'s own config. Instructions over 20,000 bytes go in `<scratch>/corral-instructions.md`, which `AGENTS.md` points to (`agy` loads at most 24,000 bytes of one file). `agy` reads the repo's `AGENTS.md` and `GEMINI.md` itself; when a repo has neither, `CLAUDE.md`, `CORRAL.md` and `.corral/CORRAL.md` are added as for Codex. `antigravity-json.ts` turns its step updates into `RunEvent`s, and a quota error into `rate_limited` (D3). Like Codex it has no streaming session.
- **Messages to live runs.** Developer and reviewer runs get a fresh agent CLI process each. With Claude Code it starts in stream-json input mode with `--replay-user-messages` (like a warm PM session), so the server can send `run.message` (`runId`, `leaseEpoch`, `text`) to a live run: the runner writes it to stdin as a user message and records it as a `message` run event in the transcript. Claude Code takes it into the turn under way, or as the next turn. Once the CLI has replayed every message and ended its turn with a `result` line, the runner closes stdin and the CLI exits as `-p` would; the run then ends if the agent reported its outcome, or gets its one resume to report as before. A message with a stale lease epoch is ignored (fencing). One the run can't take (a Codex run, a PM run, or a run that has reported, stopped or ended) gets a `run.message.rejected` reply with the reason and, while the run is live, a note in its transcript; messages are never dropped silently. The API is `POST /api/projects/:slug/runs/:runId/messages` (`{ text, attachments? }`, attachments being project image IDs referenced at the end of the text): the message is kept as the human's comment on the task with a `run.message_sent` audit entry, forwarded as `run.message`, and answered 202. A run that isn't live (queued, ended or stopping, no longer holding the task's lease, a PM run, or no runner connected) gets 409 `run_not_live` with a readable `reason`, and nothing is recorded. **Task edits (PRD §7.3):** when a human's `PATCH` changes the description or acceptance criteria of a task a live developer or reviewer run holds, the server tells the run through the same path: a message (kept as the human's comment, `run.message_sent`) saying what changed (description, and criteria added, removed or reworded) with the new text and criterion IDs. When the run can't take messages (its runtime isn't in `RUNTIMES_TAKING_MESSAGES`, e.g. Codex, or it hasn't started, or no runner is connected) it gets a pinned comment with the same text instead (`task.edit_pinned` audit entry), which the agent sees through `get_task` and the next run reads first. A task no live run holds gets nothing.
- **Starting Reins conversations.** `POST /api/reins/sessions` accepts an optional UUID `id`. The session and first human message are committed together and published before the response; the initial PM turn is queued asynchronously. Retrying the same ID in the same project returns the existing thread without another message or turn; using it in another project returns 409 `plan_session_project`. A runner taking `pm` must be online before anything is stored (503 `runner_offline` otherwise), with the runtime signed in (400 otherwise, read from the runners' hellos), and Juno not paused (409 `pm_paused`). Queue failures are saved as PM error messages and published through `plan.message`, followed by the updated `plan.session`.
- **Conversation titles.** A new conversation is titled with the first line of its first message at once. Reins then sends a runner with the conversation's runtime an `ask` job (the agent capability, D36) carrying a prompt built from that message and any attached task, answered by one call of the CLI with no tools, so no server calls a model itself (D2, D9). The server keeps at most 6 words and 60 characters, without quotes or end punctuation, saves it only if the title is still the fallback, and publishes `plan.session`. It's a setup job, not a run, so it takes no PM slot and doesn't hold up the turn; on failure or timeout the fallback stays and the error is logged.
- **Release notes (COR-128).** When a deployment is recorded the server matches its commits to the project's tasks by `tasks.mergeCommitSha`, and sends a `release_notes` setup job with a prompt listing each task's ref, type, title and description and the subjects of the commits with no task. The job goes to the longest-connected runner that has the default runtime (Juno's is Reins', D36), which answers with one call of that CLI (`claude -p`, `codex exec` or `agy`) with no tools and a 2 min limit. It's a setup job, not a run, so it takes no PM slot and doesn't hold up a turn. Deployments are written one at a time, oldest first. The server stores the answer and sets `notesStatus` to `ready`, adding at the end any task ref or commit subject the answer left out. If the job fails or times out it stores a plain list (refs and titles by type, then the commit subjects) and sets `failed`. If no runner can take the job, or the runner disconnects during it, the deployment stays `pending` and is tried again whenever a runner connects, which also covers a server restart. Each write publishes `deployment.updated`.
- **Warm PM sessions (D9).** Reins' turns run in the agent capability (`apps/runner/src/stable/agent`), which keeps a conversation's process warm by its warm key; what follows describes that, and Factory's own PM path in `factory-runner` no longer gets turns (D36). A PM turn's process stays alive after its run ends, keyed by Plan session, so the session's next message skips CLI startup: the runner sends it over stdin to the same process, whose `result` line ends that turn's run. It's reused only when it's idle and alive with the same agent session ID and model; otherwise it's killed and the turn cold-starts with `--resume`. The process group is killed after `CORRAL_PM_WARM_SECONDS` idle (default 300, `0` for one process per turn), on stop or timeout of its turn, and on runner shutdown. The server sees only runs, so an idle process holds nothing (PM turns have no concurrency; D13).
- **Setup jobs, not only agent runs.** The server can send the runner short jobs that return data and touch nothing. The first is `list_repos`: it runs `gh` inside the runner and returns the repositories its GitHub login can see, so the UI can offer a picker when adding a project. It returns `nameWithOwner`, `description`, `isPrivate`, `updatedAt`, `defaultBranchRef` and `viewerPermission`, using `gh api --paginate "/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100"` (or `gh repo list <owner> --json …`). The GitHub token never leaves the runner (as with `claude` under D2). The server caches the result for a few minutes. Repos where `viewerPermission` is below WRITE, and repos already used by a project (D13), are shown but can't be picked. If `gh` isn't signed in, the job returns that state, and the UI shows the `docker exec` login step (D12). A pasted GitHub URL is checked with the same job.

## Repo layout (Turborepo + pnpm workspaces)

Services and frontends are apps; packages hold only what more than one app
uses, grouped by where it may run (D40).

```
apps/
  factory-svc/      Factory: Hono API, scheduler, orchestrator, GitHub client, SSE
  stable-svc/       the Stable service: runner and app sockets, /api/stable
  reins-svc/        Reins (D36): conversations, turns, tools, cards; port 4400
  library-svc/      Library (D38): sources, pages, the librarian; port 4600
  mcp-svc/          the MCP gateway (D37); port 4500
  demo-svc/         every service in one process: pnpm dev:demo and its seed
  runner/           the runner: src/stable (every runner: connection, credential,
                    update status, agent CLI adapters, agent turns) and
                    src/factory (Factory's capability: run manager, worktrees,
                    integration, MCP tools, jobs)
  web-ui/           the Nuxt shell: module rail, extends every layer
  factory-ui/       Factory's layer: pages, features and queries
  stable-ui/        Stable's layer: machines, add machine, updates
  reins-ui/         Chat (Reins) layer
  library-ui/       Library's layer
packages/
  shared/           safe in the browser and in Node
    contracts/      zod schemas + types: HTTP API, runner messages, outcomes,
                    events; app-links (how services call each other)
    core/           pure domain logic: task state machine, transitions, gates
    stable-protocol/ Stable's protocols, status, runtimes, run events
    tsconfig/       shared TS configs
  frontend/
    ui/             shadcn components, App* composites, theme (a Nuxt layer)
  backend/
    stable/         the hub every service embeds, its client, enrollment, routes
    app-tools/      apps' agent tools: definitions, /api/agent-tools, AppToolbox (D35)
    db/             Drizzle schema + migrations, one database (D35)
    mcp-tokens/     MCP tokens: Factory manages them, the gateway checks them
```

- **Boundaries are checked** (`scripts/check-boundaries.ts`, with lint): shared code imports only shared; frontend and backend import their own kind and shared, never each other; no service imports another outside tests and `apps/demo-svc`.
- **Services talk through links.** `@corral/contracts/app-links` has each link's interface and its HTTP client (`ReinsLink`, `FactoryLink`). In one process (the demo, Factory's tests) each service's `embed…` function builds it, and Factory takes those as options (`apps/factory-svc/src/embeds.ts`) without importing the service.
- **`packages/backend/stable`, `packages/shared/stable-protocol` and `apps/runner/src/stable` know no app.** A new app adds a service (attached with `StableAppClient`), a runner capability, and a layer.
- **`packages/shared/core` has no I/O.** The state machine, transition rules and gate checks are the most important code in Corral. Keep them pure and heavily unit-tested. The web app can reuse them to explain why a task is blocked or waiting.
- **`packages/shared/contracts` is the boundary** between the web layers, the services and the runner, so a protocol change is a type error everywhere at once.

## Stack

| Concern | Choice | Notes |
|---|---|---|
| Monorepo | Turborepo + pnpm workspaces | |
| Frontend | Nuxt + shadcn-nuxt (shadcn-vue on Reka UI) | D32 |
| Server framework | Hono on Node | WebSocket + SSE helpers |
| Database | Drizzle (Postgres dialect). Postgres in Docker when deployed; PGlite (embedded Postgres) in development and tests (D14) | One schema, two drivers, picked by `CORRAL_DATABASE_URL`. Supports atomic `UPDATE … WHERE status = 'ready' RETURNING` claims. PGlite is single-connection, so concurrency is only proven against Postgres in CI. Only the server opens the database, whichever driver. |
| Runner | Node/TypeScript | Resolves PRD §8.2 "Rust or Node". Shares `contracts`. |
| Evidence / blobs | Local filesystem behind a `BlobStore` interface → S3-compatible later | |
| GitHub | Server decides every GitHub action (open PR, CI status, merge) and sends each API call to a runner as a `github` setup job running `gh api`; runner does `git push` | Merge gates stay server-side. The GitHub login stays in the runner container (D8). Later: GitHub App, plus per-run scoped tokens (R10). |

## Storage (D8)

Each kind of data has exactly one source of truth.

| Store | What lives there | web | server | runner | agent (`claude` / `codex`) |
|---|---|---|---|---|---|
| **Database** (Postgres deployed, PGlite in dev; D14) | Factory's schema: projects, tasks and their subtasks, delivery records, criteria, dependencies, status, leases (with fencing epoch), runs, comments, reviews, evidence *records*, proposed plans, settings, audit log. Reins' schema (D36): conversations, messages, turns with their transcripts, and its agent. Stable's: enrolled machines. | — | **R/W** (each app its own schema; Factory reads Reins' conversations and Reins reads Factory's projects, tasks and plans, D35) | — | — |
| **Blob store** (local folder → S3) | Screenshots, videos, test/CI logs, run transcripts. Immutable, content-addressed (sha256). | — | **R/W** (stores uploads, serves files) | — | — |
| **Target repo: default branch** (GitHub) | Merged code, `CORRAL.md`, wiki, agent role instructions. Canonical docs = default branch. | — | — | **R** (`git fetch`) | **R**, PM only, through a read-only checkout (D9) |
| **Target repo: task branches** (GitHub) | Work in progress per task | — | **R** (diffs for PR/gate checks) | **R/W** (`git push`, only to the branch it holds a lease for) | — |
| **Target repo: task branches and candidate refs** (GitHub) | Integrated task work; `corral/candidates/<operation>` for CI on a candidate | — | **R** (heads, checks; deletes candidate refs) | **R/W** (`git push` with no task lease, D8's exception: only under an integration operation journal, with a compare-and-swap on the expected SHA for the task's branch) | — |
| **GitHub PRs / CI** | PR state, CI results, mergeability, merges | — | **R/W** (open/update PR, read CI, merge) | — | — |
| **Stable's data directory** (D34) | Enrolled machines: names, hashed credentials, unexpired join tokens (hashed). Only the `stable` service opens it; runner status itself is in memory. | — | — | — | — |
| **Runner disk** | Identity, machine credential, bare clone, worktrees, dependency store, transcript spool. **Not** a source of truth; losing it costs at most uncommitted work. | — | — | **R/W** | **R/W**, own worktree + scratch only |

### Access rules

- **web** touches no storage directly. Everything goes through the server's HTTP API and SSE, including images (the server serves blobs).
- **runner** never opens the database or blob store. Events, outcomes and uploads go to the server over the WebSocket.
- **agents** reach Corral only through per-run MCP tools, which the runner forwards with the run's lease token.
- **The runner pushes, not the agent.** The agent commits in its worktree; the runner pushes when the agent reports `pr_opened` / `pr_updated` (or through an MCP `push` tool), keeping the push path fenced.
- **Before merging,** the server re-checks GitHub directly. It never relies only on its cached copy of PR/CI state.
- **No credentials in any Corral store.** Each agent CLI's login stays in its own config (`claude`'s and `codex`'s); the GitHub token stays in `gh`'s own config (the keychain on macOS, a volume in the runner container) (D2, D12).

### Layout on disk (POC)

The root is configurable (env vars). `pnpm dev` puts it in the checkout's own `.corral/` folder, so several checkouts (e.g. agents in separate worktrees) can run at once without sharing a database; it picks free ports too and writes them to `.corral/dev.json`. An app started on its own without those env vars falls back to `~/.corral/`. In the containers, `server/` and `runner/` are separate volumes, each mounted only into its own container (D12).

```
~/.corral/
  server/
    pgdata/                     PGlite data (dev only; deployed uses Postgres, D14)
    blobs/sha256/ab/cd…         content-addressed files
  stable/                       the standalone Stable service (D34)
    machines.json               join tokens and machine credentials, hashed
  runner/
    config.json                 runner ID
    stable-credential           this machine's credential from Stable, once
                                it joined with a join token (mode 600)
    repos/<repoId>.git          bare clone, fetched before each job; fetches
                                and worktree changes run one at a time per clone
    worktrees/<taskId>/         one per task, removed on merge, approved spike
                                or task or project deletion, or by a
                                sweep_worktrees job when outside its keep list;
                                uncommitted work keeps it in place
    worktrees/<taskId>-review/  read-only review checkout, removed with the
                                task's worktree
    worktrees/pm-<projectId>-<planSessionId>/
                                read-only default-branch checkout, one per Plan
                                session; stable so the agent CLI can resume;
                                expires after 24 hours idle and the next turn
                                recreates it at the same path
    scratch/<runId>/            evidence and other agent scratch output, deleted
                                once run.ended has gone out
    scratch/pm-<projectId>-<planSessionId>/
                                the same, one per Plan session when PM
                                processes stay warm (D9); swept with its session
    spool/<runId>.jsonl         the agent's raw output while the run is live,
                                deleted once run.ended has gone out
    turbo-cache/<projectId>/    Turbo's local cache, shared by the project's
                                worktrees (TURBO_CACHE_DIR); pruned by the sweep
```

Backing up `server/` backs up all of a dev instance's state. For the deployed instance, back up the Postgres database (`pg_dump`) and the server volume (blobs) (D14).

### Flows

- **Evidence files:** the agent saves a file to a scratch folder outside the repo → calls MCP `attach_evidence(criterionId, path)` → the runner uploads it to the server → the server hashes it, stores the blob, and records task, review round, criterion, type and hash in the database. Immutable blobs mean evidence survives force-pushes and worktree cleanup (PRD §7.7). A video other than MP4 is converted first, in the scratch folder, to an H.264/AAC MP4 with `+faststart` so Safari can play it, and the 25 MB limit applies to that copy; an `.mp4` goes up untouched. If ffmpeg is missing, the conversion fails or the MP4 is over the limit, the original goes up (if it fits) with a run note saying why. A note (D21) is `attach_evidence(criterionId, kind: "note", note)` with no path: the runner forwards it as is, no blob is stored, and the row's file name, content type and blob are null. Notes count towards complete evidence like files, and the reviewer sees their text in its prompt and in `get_evidence`.
- **Evidence downloads:** `GET /api/evidence/:id/file` advertises `Accept-Ranges: bytes`. Single byte ranges (closed, open-ended or suffix) return 206 with `Content-Range` and the selected length; unsatisfiable ranges return 416 with `bytes */<size>`. Malformed ranges, unsupported units and multipart ranges fall back to the full 200 response. Content type, inline filename and immutable private caching are preserved. The current blob interface loads the whole file before selecting bytes.
- **PR evidence:** the PR body contains the plain-English summary, per-criterion pass/fail, and a **link to Corral's evidence page**. No images are committed to the repo or uploaded to GitHub. Images show for others once Corral is hosted. (This is how D4's "attached to the PR" is implemented.)
- **Transcripts:** the runner writes the agent's raw output to its own `spool/` for the length of the run, and nothing reads that copy. It forwards events live (server → SSE → web), and the server appends them to a spool of its own. At run end the server stores the full JSONL in the blob store; the database stores only run metadata and the blob pointer. Transcripts never go in Postgres.
- **Design bundles (D20):** a version's static bundle is one **tar archive** (ustar, as `tar -cf` writes it on the runner; read by `unpackBundle` in `packages/shared/core`) stored as a blob. `unpackBundle` rejects a malformed archive with an error naming the entry or offset: bad header checksum or numeric field, truncation, a bad extended header, or data after the end marker. Two files with the same path are rejected too, so no entry silently wins. Links, other non-file entries and unsafe paths are skipped on purpose. The server serves its files at `GET /api/designs/:versionId/files/<path>` (a bare `files` redirects to `files/`, which is `index.html`) with `Content-Security-Policy: sandbox allow-scripts; … connect-src 'none'; …` and `X-Content-Type-Options: nosniff`, and a content type from the file's extension. The path is checked as sent, before routing: `..`, `.`, empty segments, absolute paths, drive letters, backslashes and their percent-encoded forms get a 400. The web app shows the bundle only in `<iframe sandbox="allow-scripts">` (`DesignPreview`, and the full-size page `/designs/:versionId`).
- **GitHub state:** the server keeps a copy of PR number, head SHA, CI status and mergeability, updated from webhooks or polling.

### Evidence (D21)

Human evidence is what a person uses to judge each acceptance criterion: screenshots and video, real requests and responses, before/after metrics, and the reviewer's per-criterion note. File evidence follows the upload flow above. A criterion with nothing visual to show, such as a refactor with no behaviour change, may instead have a written explanation without a file. The reviewer judges the explanation; its per-criterion verdict note is the proof.

Lint, typecheck, tests and build are gates, never attached as criterion evidence. The developer runs them and the project's required CI checks gate merge. The reviewer reviews the diff instead of rerunning them, unless the project has no required checks, when it runs them itself without the cache ([D26](decisions.md#d26--reviewers-review-the-code-required-ci-runs-the-gates)). Logs, test output and other raw files are agent artifacts, retained for the reviewer and debugging and collapsed in the UI. The PM writes criteria describing behaviour, never "tests pass" or "build succeeds". See [D21](decisions.md#d21--evidence-is-for-judging-criteria-checks-are-gates), which amends D4 and D19 and overrides PRD §7.7's test-results evidence.

### Moving to hosting

Point `CORRAL_DATABASE_URL` at the hosted Postgres (`pg_dump`/restore from the home-server Postgres, D14), copy `blobs/` to S3 under the same keys, point the runner at the new server URL. No schema, blob-key or contract changes.

### Known POC limitation

The agent runs as the same OS user as the runner, so it *could* run `git push` / `gh` with the user's own GitHub login and bypass the runner. In Docker (D12) the reach is limited to the runner container, but within it the problem is the same. In the POC only the agent's instructions prevent this. Partial mitigation: spawn agents with no `GH_TOKEN` in their environment and a git config whose push URL fails. Real enforcement comes with hosting: per-run, branch-scoped tokens (R10).

## Deployment (D12)

Develop and first run on the laptop with `turbo dev`. Deploy as Docker containers with Docker Compose on the user's home server.

```
Internet ──▶ Cloudflare Tunnel ──▶ Cloudflare Access (login)
                                          │
                     ┌────────────────────┼──── private Docker network ─────────────────────┐
                     │                    ▼                                                 │
                     │   ┌─────────────────────────┐  /api/** + SSE  ┌──────────────────┐   │
                     │   │ web: static Nuxt build  │ ──────────────▶ │      server      │   │
                     │   └─────────────────────────┘                 │  volume: server/ │   │
                     │   ┌─────────────────────────┐       SQL       │                  │   │
                     │   │ postgres (D14)          │ ◀────────────── │                  │   │
                     │   │ volume: postgres data   │                 └────────▲─────────┘   │
                     │   └─────────────────────────┘                          │ WebSocket   │
                     │                                               ┌────────┴─────────┐   │
                     │                                               │      runner      │   │
                     │                                               │ claude, codex,   │   │
                     │                                               │ gh, git, chromium│   │
                     │                                               │ volumes: runner/,│   │
                     │                                               │ agent + gh confs │   │
                     │                                               └──────────────────┘   │
                     └──────────────────────────────────────────────────────────────────────┘
```

| Container | Contents | Volumes | Exposed |
|---|---|---|---|
| `web` | Static Nuxt build and a server that proxies `/api/**` to `server` | — | Through the tunnel only, behind Cloudflare Access |
| `server` | Hono control plane | `server/` data dir (blobs) | API: Docker network only. Optional runner-only port: tailnet (D25) |
| `library` | Library (D38): sources, staging, pages, the read log and the librarian's turns | — | No. Docker network only; web proxies `/api/library` |
| `mcp` | The MCP gateway (D37): every app's tools for agents outside Corral, for a Corral token | — | Host loopback (`CORRAL_MCP_BIND_ADDRESS`, port 4500) for the tunnel's MCP hostname, behind a Cloudflare Access service-token policy ([guide](operations/mcp-clients.md)) |
| `postgres` | Postgres (D14) | Postgres data dir | No. Docker network only |
| `runner` | Runner daemon, `claude`, `codex`, `agy`, `gh`, `git`, headless Chromium, target-project toolchains (Node/pnpm etc.) | `runner/` data dir, `claude` config, `codex` config, `agy` config (`~/.gemini`), `gh` config | No. Dials out to `server` |

Rules:

- **Only `web` and the MCP gateway are exposed publicly,** the gateway on its own hostname behind a Cloudflare Access service token and a Corral token (D37). The other exception is the optional authenticated runner-only port exposed on the private tailnet (D25). Never publish the server API port to the host or tunnel.
- **Runner listener configuration:** set `CORRAL_RUNNER_LISTEN=host:port` (IPv6: `[address]:port`) on the server to enable the separate listener, and set the same nonempty `CORRAL_RUNNER_TOKEN` on the server and every runner. Startup fails if the listener is configured without the token. Each runner sets `CORRAL_SERVER_URL=http://<tailnet-host>:<runner-port>`; it sends the token as `Authorization: Bearer …` on `/runner`. Missing or wrong credentials close with code 4003 and reason `Missing or invalid runner token`, with a credential-free server warning. Without a token, the internal endpoint remains compatible; keep it on localhost or the private Docker network. The home-server Compose passes the shared token to both processes, turns the listener on only when the token is set, and publishes port 4200 with a configurable host binding (`CORRAL_RUNNER_BIND_ADDRESS`, default `127.0.0.1`; `CORRAL_RUNNER_PORT`, default `4200`). Set the binding to the home server’s Tailscale IP for remote access. The HTTP API remains unpublished. The independent `deploy/runner/docker-compose.yml` runs only the runner, with separate data and CLI config volumes; see [the WSL2 guide](runner-wsl2.md). Remote runners use Linux or WSL2 and pull updates from GitHub (runner updater task).
- **Credentials are set up by the user, by hand.** After the first `docker compose up`, the user runs `docker exec -it <runner> claude`, `docker exec -it <runner> codex login --device-auth`, `docker exec -it <runner> agy login --no-browser` and `gh auth login` once. The configs persist on volumes. No model-provider token goes in a Compose file, `.env` file or Corral config (D2).
- **Linux, not just macOS.** The runner image is Linux. No keychain, `open` or BSD-only flags anywhere in runner code.
- **Everything environment-specific is config:** data dirs, server URL, bind address, ports.
- **Heartbeats on long-lived connections.** Cloudflare drops proxied connections idle for about 100 seconds, so SSE streams send a heartbeat comment well inside that, and the runner WebSocket pings regardless.
- **No Docker socket in any container.** Agents have broad permissions inside the runner; they must not be able to start containers on the host. One container per task is a later `RunnerProvider`.
- **Resources:** the [estimates below](#resource-expectations) apply to the home server. The runner container should get a memory limit sized for the configured concurrency.

## Runner implementation rules

TypeScript is fine for performance: the runner is I/O-bound (model latency, git, tests, network), and concurrency is a handful of agents. These rules matter more than the language:

1. **Never block the event loop.** No `execSync`, `spawnSync`, or synchronous reads/parses of large files. A stalled loop delays heartbeats, and a late heartbeat can expire a healthy run's lease. Keep the heartbeat timer independent of agent work.
2. **Kill whole process trees.** Agents start dev servers, headless browsers and test watchers. Spawn each agent in its own process group (`detached: true`) and stop it with `process.kill(-pid, signal)`: graceful signal first, then `SIGKILL` after the grace period (PRD §9.3). Stopped runs must not leave orphaned processes holding RAM or ports. The same goes for any exit: once the CLI has exited, the runner sends the rest of its group SIGTERM and, after the grace period, SIGKILL, without waiting for them. `run.ended` and saving work depend only on the CLI and the runner's own git. An idle warm PM process hasn't exited, so what it started stays up. A process that called `setsid` has left the group and can't be reached this way; if it holds the CLI's output open, the run still ends 2 s after the CLI exits. The server sends `run.stop` as it accepts `report_outcome`, often before the `tool.result`. A `stopped` stop that arrives while that call is open waits for the answer, so the agent gets it; after an accepted outcome the runner waits a further 20 s for the agent to exit on its own before signalling. Any other stop (a human's, the time limit) signals at once. `run.ended` says what cut the run off: the time limit, the server's stop reason, a runner shutdown, or a signal Corral didn't send (an exit by signal, or an exit code of 128 + the signal number, as a CLI that handles SIGTERM gives). It carries the agent's last transcript activity, and the server puts both in the run's error. A developer run on a branch that was stopped before reporting (time limit, runner shutdown, an outside signal, or a `run.stop` with `keepWork`: a human's stop or the kill switch) saves its work once the agent has exited and before `run.ended`: uncommitted changes become a WIP commit, pushed to the task branch within one more `STOP_GRACE_MS`, and `run.ended.wipSha` names it. A clean worktree pushes nothing. A heartbeat from a started run still exiting after a human stop or the kill switch doesn't revoke its push, unless a newer run holds the task or the task was deleted. Stops without `keepWork` (a lost lease, a deleted task or project, an accepted outcome) revoke permission to push (D8). Immediately before a WIP push, the runner also requires an open connection and a lease acknowledgement from run start or a heartbeat, valid for two heartbeat intervals with enough time left for the bounded push. After sleep or disconnection it keeps the WIP commit local instead. This is a bounded freshness check, not GitHub-side fencing: a revocation still in transit can race a push.
3. **Stream, don't buffer.** Read agent `stream-json` output line by line, write transcripts to disk as they arrive, and send events to the server in batches. Never hold a whole transcript in memory.
4. **Distribution later:** if Corral is sold, compile the runner to a single executable (`bun build --compile` or Node single-executable apps). Not needed for the POC.

## Resource expectations

Unless `CORRAL_RUNNER_SLOTS` is explicitly set, capacity is `max(1, floor(min(CPUs / CORRAL_SLOT_CPUS, memory / CORRAL_SLOT_MEMORY)))`. The default budget is **2 CPUs and 2.5 GiB per slot**. Linux runners use the smaller of host resources/CPU affinity and visible cgroup v2 or v1 limits, including ancestor quotas; other hosts use available CPUs and total memory. Limits are read at startup, not current free memory. Settings reports each runner's capacity, source, and (for derived capacity) detected resources and budget. Older runners report an unavailable source until updated.

For example, 8 CPUs with 10 GiB gives 4 slots, 8 CPUs with 4 GiB gives 1, and 32 CPUs with 64 GiB gives 16. Explicit slots bypass budget derivation. This is a concurrency budget, not a reservation or an OOM guarantee: allow headroom for the daemon and large builds, and tune the budgets or override for the workload. Even a machine smaller than one budget gets one slot.

Rough estimates, to be checked against real measurements once built.

**Corral itself**

| Process | Dev (`turbo dev`) | Built |
|---|---|---|
| web | 300–600 MB | ~20–50 MB (static files + `/api` proxy) |
| server (incl. PGlite in dev) | 150–300 MB | 150–250 MB, plus Postgres ~50–150 MB |
| runner | 80–150 MB | 50–100 MB |
| Turbo daemon / watchers | 50–100 MB | — |
| **Idle total** | **~0.6–1.1 GB** | **~250–400 MB** |

**Per active run**

| Run | Estimate |
|---|---|
| Developer (agent CLI + target dev server + headless browser + test spikes) | ~1–3 GB |
| Reviewer | ~0.3–1.5 GB |

At the PRD defaults (1 developer + 1 reviewer): **~2–5 GB peak**. Comfortable on 16 GB; tight on 8 GB above concurrency 1.

**Disk:** each worktree needs its own dependency install (often 0.5–1 GB for `node_modules`). Use pnpm's shared store, install when the worktree is created, and remove worktrees promptly after merge (never discarding uncommitted work; PRD §7.4).

- **Task worktrees** are removed when the task merges, when a spike is approved, and when the task or its project is deleted. The hourly sweep is the backstop for any of these that didn't reach a runner ([flows.md](flows.md) step 10).
- **PM worktrees** (`pm-<projectId>-<planSessionId>`) expire after 24 hours idle: a sweep removes one once its Plan session's `updatedAt` is older than `PM_WORKTREE_TTL` and no turn is active. They hold nothing of their own, and the next turn recreates the checkout at the same path, so the agent session still resumes.
- **Uncommitted developer work is always kept.** A developer worktree with uncommitted changes survives every cleanup and sweep until someone removes it by hand. Review and PM checkouts are read-only by contract, so they're force-removed.

**Possible later addition:** the runner checks free memory before claiming work. Not needed for the POC.

## Tasks with subtasks (D31)

A task with subtasks is a `tasks` row with status `parent`, and its subtasks point at it through `tasks.parent_id`. The parent's own `delivery_*` columns carry its delivery (the task's branch, the task's PR, review mode and state), which server code reads through the `deliveries` mapping in `packages/backend/db/src/delivery-rows.ts`. One task delivering alone has an unlisted parent with no number. Engine queries filter on working statuses, so a parent matches none of them. `apps/factory-svc/src/parents.ts` holds its rollup, dependency rule and deletion, `apps/factory-svc/src/deliveries.ts` reads deliveries, and `packages/shared/core/src/parent.ts` holds its stage.

