# Reins: the conversational agent for all of Corral (D36)

Reins is the app you talk to. Its agent (Juno) plans and acts across every app on Corral (Factory, Stable, later Docs) through the tools each app publishes (D35). It used to be Factory's Plan. This page is the target design and the order of the break-out; D36 in [decisions.md](decisions.md) is the decision.

```
apps/reins-ui ──/api/reins──▶ Reins server ──attaches as 'reins'──▶ Stable ◀── runners (stable-runner: generic agent turns)
                               │  reins schema                         ▲
                               ├──tool calls──▶ Factory /api/agent-tools (board, tasks, proposals, controls…)
                               └──tool calls──▶ Stable  /api/agent-tools (machines)
```

## 1. Agent turns are a Stable service, not app code on the runner

Any app can run an agent turn on the network without runner code of its own. `apps/runner/src/stable` gains a generic **agent capability**, registered once per app that uses it (`agentCapability('reins')` in `apps/runner`). It owns what Factory's run manager did for PM turns: the CLI process (one-shot or a warm session kept per `warmKey`), an optional read-only checkout of a repository, the per-turn MCP server (tools from JSON Schema specs, calls forwarded to the app), the ordered outbox and spool, and stopping.

Messages inside the app's envelope (`@corral/stable/agent`, zod):

| Direction | Message |
|---|---|
| app → runner | `agent.start { turnId, epoch, runtime, model, prompt, fallbackPrompt, systemPrompt, resumeSessionId, warm: { key, idleSeconds } \| null, workspace: { kind: 'scratch' } \| { kind: 'checkout', repository, ref }, tools: AppToolSpec[], timeoutSeconds }` |
| app → runner | `agent.stop { turnId, reason }`, `tool.result { callId, ok, result \| error }`, `job.request { jobId, job: { kind: 'ask', runtime, prompt, model, timeoutMs } }` |
| runner → app | `agent.started { turnId, epoch, agentSessionId, resumeFailed? }`, `agent.events { turnId, epoch, events: RunEvent[] }`, `agent.ended { turnId, epoch, exit, agentSessionId, timings? }`, `tool.call { turnId, epoch, callId, tool, input }`, `job.result` |

Active turns go in hello and heartbeats as the app's `activeRuns` (`runId` = turnId, `leaseEpoch` = epoch), so Stable's reconciliation works unchanged. Placement uses the runner role `pm` (runners keep `CORRAL_RUNNER_ROLES`).

## 2. The Reins server

`apps/reins-svc` (routes, services, Stable peer; embeddable like Stable, so the Factory server hosts it when `CORRAL_REINS_URL` is unset: tests, the demo, and for now `pnpm dev` and the deployment) and `apps/reins-svc` (standalone, port 4400: `CORRAL_DATABASE_URL`, `CORRAL_STABLE_URL`, `CORRAL_STABLE_APP_TOKEN`, `CORRAL_FACTORY_URL`, `CORRAL_PM_WARM_SECONDS`; other apps' tools come from Stable's registry, D37).

- **Schema `reins`** (migration 0071): `conversations` (was `plan_sessions`), `messages` (was `plan_messages`), `turns` (one row per agent turn: state `queued`/`running`/`ended`, runner, epoch, agent session id, runtime and model, the prompts while queued, lease, exit, error, timings, usage, and its transcript as a JSON array, since Reins has no blob store), `agent` (Juno's name, runtime, model, pause, usage-limit hold, avatar pointer). The migration renamed the tables and their constraints, copied Juno from Factory's PM agent, and ended Factory's queued and running PM runs; historical PM runs stay in `factory.runs`, and `messages.run_id` lost its foreign key (old messages name a Factory run, new ones a turn). Column names are unchanged (`session_id`, `parent_session_id`).
- **API**: see the routes below. The shapes are `/api/plan/**`'s, under `/api/reins/**`.
- **Tools**: Reins' own (`ask_question`, `start_thread`, `list_threads`, `read_thread`, `message_thread`, `close_thread`) plus every app's catalogue through `AppToolbox`. Cards are Reins': `pendingAction { app, tool, input, summary, prepared }`, and Confirm calls the tool again with `confirmed: true` and the same `prepared`. A card from before Reins is confirmed with `prepared` rebuilt from its target and summary. `propose_plan`'s result carries `attachment: { app: 'factory', kind: 'plan', id, text }`, which Reins saves as the message showing the plan. `attach_evidence` isn't offered: the agent capability doesn't read files from the turn's scratch folder for a tool.
- **Turns**: queue → place on a Stable runner taking `pm` with the runtime (affinity to the conversation's last runner; free slots are the runner's less `slotsInUseElsewhere` less Reins' own, reported with `setInUse`) → `agent.start` with Reins' system prompt (the built-in PM instructions and notes; `.corral/agents/pm.md` and the project brief are no longer read from the checkout) → events stored on the turn → ended. Reconciled on runner connect and heartbeat; a turn whose runner stops listing it ends when its lease lapses. Fallback prompt from the saved conversation when the runner changed; warm sessions keyed by conversation. Titles via the `ask` job.
- **Pause**: Juno's own (`PATCH /api/reins/agent { paused }`, and a usage limit holds it until the reset). Factory's kill switch and update hold don't reach Reins (D16).

### Routes (`/api/reins`)

| Route | |
|---|---|
| `GET /sessions`, `POST /sessions`, `GET /sessions/:id`, `PATCH /sessions/:id` | Conversations: list, start, read (with Factory's plans), runtime before the first message |
| `POST /sessions/:id/messages`, `/actions/:actionId`, `/close`, `/read` | Message (starts a turn), card decision, close, read receipt |
| `POST /plans/:id/approve`, `POST /plans/:id/discard` | Forwarded to Factory, which keeps proposals |
| `GET /turns/:id/transcript`, `POST /turns/:id/stop` | A turn's transcript; the human's Stop. Factory's `GET /api/runs/:id/transcript` also answers for an embedded Reins turn |
| `GET /attention` | Open conversations waiting on the human, as the Inbox's `plan_thread` items (a bare array) |
| `GET /agent`, `PATCH /agent` | Juno's settings and pause |
| `GET /events` | Reins' SSE when standalone; embedded, its events go through Factory's `GET /api/events` |
| `/app/ready`, `/app/conversations`, `/app/conversations/:id/plan-approved` | Other apps, with the app token: may a turn start, start a conversation (idempotent by id), a plan's approval closed one |

Factory serves `/api/reins-link/**` (app token) for standalone Reins: a conversation's plans, may it close, closing it (Drafts and proposals discarded), approve and discard a plan, and recovery questions and answers.

## 3. Factory keeps its data, offers tools

- Factory publishes its PM tools at `/api/agent-tools` (`@corral/app-tools`): the handlers of `pm-board-tools`, `pm-direct-tools`, `pm-calls`, `pm-decisions`, reading `{ conversationId, projectId, actor }` instead of a plan session row. Their confirm and gate policies become the tool's `confirm`/summary.
- **Proposals stay Factory's** (`plans`, `plan_tasks`, `plan_deliveries`, keyed by conversation id). `propose_plan` returns the plan; Reins stores it on the message as `attachment: { app: 'factory', kind: 'plan', id }`, and the Reins UI renders Factory's plan card, approving through Factory's API.
- Factory stops running PM turns: `PmDispatch`, plan sessions, PM cards, the `pm` run role path and `/api/plan/**` went. Recovery triage and a design's build ask Reins to start a conversation, with an id derived from the stop or the design version, so asking twice starts one. `approve_plan` checks Reins' messages for the human's reply. The Inbox lists Factory's items; the web merges in Reins' `/attention`. Factory's agents page keeps its PM entry working: its row stays (historical runs need it), but it shows and edits Reins' agent (name, runtime, pause) and counts its live turns.

## 4. Web

`apps/reins-ui` (from `apps/factory-ui/app/features/plan` and the Plan pages): the Reins module in the rail at `/reins/**`, its own API client for `/api/reins/**`, and the Plan sidebar. The Inbox (Factory's layer) shows Reins' waiting conversations through Reins' queries, and uses Reins' thread components.

## Order of the break-out

1. Rename: the `plan` schema becomes `reins`, the module and routes become Reins, and Juno's instructions say Reins. Data preserved.
2. Generic agent turns in `stable-runner` (section 1), with Factory's PM path still in place.
3. Factory's PM tools published as app tools (section 3, first bullet).
4. The Reins server (section 2), embedded in the Factory server first. **Done.**
5. Factory stops running PM turns; recovery and Inbox switch to Reins. **Done.** Not yet: SSE for a standalone Reins reaches the web only through `/api/reins/events`, which the web doesn't read yet.
6. `apps/reins-ui`; then `apps/reins-svc` standalone, Compose and `pnpm dev`.
