# Reins: the conversational agent for all of Corral (D36)

Reins is the app you talk to. Its agent (Juno) plans and acts across every app on Corral (Factory, Stable, later Docs) through the tools each app publishes (D35). It used to be Factory's Plan. This page is the target design and the order of the break-out; D36 in [decisions.md](decisions.md) is the decision.

```
layers/reins ──/api/reins──▶ Reins server ──attaches as 'reins'──▶ Stable ◀── runners (stable-runner: generic agent turns)
                               │  reins schema                         ▲
                               ├──tool calls──▶ Factory /api/agent-tools (board, tasks, proposals, controls…)
                               └──tool calls──▶ Stable  /api/agent-tools (machines)
```

## 1. Agent turns are a Stable service, not app code on the runner

Any app can run an agent turn on the network without runner code of its own. `@corral/stable-runner` gains a generic **agent capability**, registered once per app that uses it (`agentCapability('reins')` in `apps/runner`). It owns what Factory's run manager did for PM turns: the CLI process (one-shot or a warm session kept per `warmKey`), an optional read-only checkout of a repository, the per-turn MCP server (tools from JSON Schema specs, calls forwarded to the app), the ordered outbox and spool, and stopping.

Messages inside the app's envelope (`@corral/stable/agent`, zod):

| Direction | Message |
|---|---|
| app → runner | `agent.start { turnId, epoch, runtime, model, prompt, fallbackPrompt, systemPrompt, resumeSessionId, warm: { key, idleSeconds } \| null, workspace: { kind: 'scratch' } \| { kind: 'checkout', repository, ref }, tools: AppToolSpec[], timeoutSeconds }` |
| app → runner | `agent.stop { turnId, reason }`, `tool.result { callId, ok, result \| error }`, `job.request { jobId, job: { kind: 'ask', runtime, prompt, model, timeoutMs } }` |
| runner → app | `agent.started { turnId, epoch, agentSessionId, resumeFailed? }`, `agent.events { turnId, epoch, events: RunEvent[] }`, `agent.ended { turnId, epoch, exit, agentSessionId, timings? }`, `tool.call { turnId, epoch, callId, tool, input }`, `job.result` |

Active turns go in hello and heartbeats as the app's `activeRuns` (`runId` = turnId, `leaseEpoch` = epoch), so Stable's reconciliation works unchanged. Placement uses the runner role `pm` (runners keep `CORRAL_RUNNER_ROLES`).

## 2. The Reins server

`packages/reins` (routes, services, Stable peer; embeddable like Stable, so the Factory server hosts it in tests and the demo) and `apps/reins` (standalone, port 4400).

- **Schema `reins`**: `conversations` (was `plan.plan_sessions`), `messages` (was `plan.plan_messages`), `turns` (new: one row per agent turn, its state, runner, epoch, agent session id, exit, usage, transcript), `agent` (Juno's name, runtime, model, paused, avatar). The migration moves the rows; historical PM runs stay in `factory.runs` as history, and `messages.run_id` loses its foreign key.
- **API** `/api/reins/**`: conversations (list, start, read, patch, close, read receipt), messages, card decisions, agent settings, `GET /attention` (conversations waiting on the human, for the Inbox), and an app-token route other apps use to start a conversation (Factory's recovery triage).
- **Tools**: Reins' own (`ask_question`, `list_threads`, `read_thread`, `close_thread`…) plus every app's catalogue through `AppToolbox`. Cards are Reins': `pendingAction { app, tool, input, summary }`, and Confirm calls the tool again with `confirmed: true`.
- **Turns**: queue → place on a Stable runner taking `pm` (affinity to the conversation's last runner, as now) → `agent.start` → events stored on the turn → ended. Fallback prompt from the saved conversation when the runner changed. Titles via the `ask` job.

## 3. Factory keeps its data, offers tools

- Factory publishes its PM tools at `/api/agent-tools` (`@corral/app-tools`): the handlers of `pm-board-tools`, `pm-direct-tools`, `pm-calls`, `pm-decisions`, reading `{ conversationId, projectId, actor }` instead of a plan session row. Their confirm and gate policies become the tool's `confirm`/summary.
- **Proposals stay Factory's** (`plans`, `plan_tasks`, `plan_epics`, keyed by conversation id). `propose_plan` returns the plan; Reins stores it on the message as `attachment: { app: 'factory', kind: 'plan', id }`, and the Reins UI renders Factory's plan card, approving through Factory's API.
- Factory stops running PM turns: `PmDispatch`, plan sessions, the `pm` run role path and `/api/plan/**` go. Recovery triage asks Reins to start a conversation. The Inbox lists Factory's items; the web merges in Reins' `/attention`.

## 4. Web

`layers/reins` (from `layers/factory/app/features/plan` and the Plan pages): the Reins module in the rail at `/reins/**`, its own API client for `/api/reins/**`, and the Plan sidebar. The Inbox (Factory's layer) shows Reins' waiting conversations through Reins' queries, and uses Reins' thread components.

## Order of the break-out

1. Rename: the `plan` schema becomes `reins`, the module and routes become Reins, and Juno's instructions say Reins. Data preserved.
2. Generic agent turns in `stable-runner` (section 1), with Factory's PM path still in place.
3. Factory's PM tools published as app tools (section 3, first bullet).
4. The Reins server (section 2), embedded in the Factory server first.
5. Factory stops running PM turns; recovery and Inbox switch to Reins.
6. `layers/reins`; then `apps/reins` standalone, Compose and `pnpm dev`.
