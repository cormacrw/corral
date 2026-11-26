# The Corral MCP: every app's tools, inside Corral and out (D37)

Every app publishes its agent tools once, through `@corral/app-tools` (D35). Two kinds of agent use them:

- **Runs inside Corral** (developers, reviewers, Juno, later the wiki's librarian) reach them through the runner's per-run MCP server.
- **Agents outside Corral** (the user's own Claude Code, Cursor and the like) reach them through the **MCP gateway**.

Both look tools up in the same registry and call them the same way. The difference is who vouches for the caller. This page is the target design and the order of the build. D37 in [decisions.md](decisions.md) is the decision.

```
 inside   run ──loopback MCP──▶ runner tool server ──tool.call over Stable──▶ starting app ─┐  checks the lease,
                                                                                            │  names the run
 outside  Claude Code ──Streamable HTTP, CF service token + Corral token──▶ MCP gateway ────┤  checks the token,
                                                                                            │  names the client
                                                                                            ▼
                                                            owning app  POST /api/agent-tools/call
                                                            (checks the toolset, runs the tool)

 registry: each app's app.hello to Stable carries { toolsUrl, catalogueHash }; Stable lists them
```

## 1. The registry, in Stable

Apps already attach to Stable (`packages/shared/stable-protocol/src/protocol.ts`). Once attached, an app says where its tools are with `app.tools { tools: { url, catalogueHash } | null }`:

- `url` is the app's base URL as other apps reach it; its tools are at `<url>/api/agent-tools`. `catalogueHash` is `catalogueHash(app, tools)` from `@corral/app-tools`, which changes with any tool's name, description, input, confirm rule or toolset.
- `AppSession.registerTools` sends it. `StableAppClient` says it again after every reconnect, and Factory's `RunnerHub` again after every attach.
- Stable keeps one entry per attached app, and pushes the whole list to every attached app as `tools { apps }`: on attach, and whenever an entry changes. An app that detaches, or attaches again under the same name, drops out until it registers again.
- The hub (embedded) and `StableAppClient` (standalone) are both a `ToolRegistry`: `tools()` and `onTools(listener)`.
- `AppToolbox.follow(registry, appToken)` takes every app the registry lists as a remote source. Apps given to the toolbox explicitly keep their own source, so an embedded app is still called in process. A change to the list drops the cached catalogues at once. An app that is down is left out, as before.
- **Stable's own tools** aren't in the registry: every app already has Stable's URL, so each adds Stable as an explicit source.
- **Factory** registers `CORRAL_FACTORY_URL` (set by `pnpm dev` and Compose). Without it, no other app gets Factory's tools. Reins registers nothing: its own tools only work in its conversations.
- **Juno** follows the registry, in standalone Reins and in Reins embedded in the Factory server. `CORRAL_APP_TOOLS` is gone.

Stable still knows nothing about what the tools do. It holds a URL and a hash per app. The registry messages are additions to the app protocol, so `STABLE_PROTOCOL_VERSION` and runners are unchanged.

## 2. Toolsets

`AppTool` and `AppToolSpec` have `toolset: string`, named `<app>.<area>` (`defineTool` refuses anything else):

| Toolset | Tools |
|---|---|
| `factory.read` | Factory's `list_*` and `get_*` tools that never take a card |
| `factory.act` | Every other Factory tool |
| `stable.read` | `stable_list_machines` |
| `stable.act` | `stable_update_machine`, `stable_forget_machine` |
| `reins.threads` | Reins' own: `ask_question` and the thread tools |
| `wiki.read` (planned) | `wiki_search`, `wiki_read`, `wiki_list`, `wiki_feedback` |
| `wiki.curate` (planned) | the librarian's tools |

The runner's copy of the spec (`@corral/stable/agent`) doesn't carry `toolset`: the runner doesn't need it, and leaving it out keeps the agent contract hash, so runners need no update.

- **Runs:** the starting app picks the toolsets for each role, as config in that app. Reins gives Juno everything, as now. Factory gives developers, designers and reviewers `wiki.read` (`RUN_TOOLSETS` in `apps/factory-svc/src/run-app-tools.ts`), which offers nothing until an app registers it. The wiki will give its librarian `wiki.read` and `wiki.curate`.
- **Outside clients:** the token lists the toolsets it was granted.
- **Checked twice.** The caller decides which tools an agent is offered, and `callTool` refuses a call whose toolset isn't in the context's `toolsets`, before any card or input check. A misconfigured caller still can't reach a tool it wasn't granted. `AppToolbox.toolsets()` lists every toolset on offer, for a caller given all of them.

Factory's own role tools (`packages/shared/contracts/src/tool-definitions.ts`) aren't app tools. They stay as they are, and a run's app tools are added beside them:

- **Offering:** when a run is dispatched, Factory puts the specs of every other app's tool in the role's toolsets that never takes a card into the job's `appTools`, and the runner serves them beside the role's tools. A run has no conversation to show a card in, so `always` and `maybe` tools aren't offered.
- **Calling:** the runner forwards the call with the run's lease epoch as for any tool. Factory checks the lease, then calls the owning app with the run as the caller (`{ kind: 'run', app: 'factory', runId, role }`), the role's toolsets, and the run's project.
- **One toolbox:** the Factory server keeps one `AppToolbox` (Stable's tools, Factory's own in process, and the registry), which an embedded Reins uses too.
- **Older runners:** `appTools` on a job is optional and doesn't change the tool contract hash, so an older runner just doesn't offer them.
- **Apps on Stable with runner code:** attaching to Stable drains every runner without that app's code until it updates, as for any app (D34). An app that only offers tools, like the gateway, needs a way to attach without runner code (step 4).

## 3. Caller identity

`AppToolContext` becomes:

```ts
interface AppToolContext {
  caller:
    | { kind: 'run', app: string, runId: string, role: string }
    | { kind: 'external', tokenId: string, tokenName: string, client: string | null, sessionId: string }
  toolsets: string[]
  projectId: string | null
  conversationId: string | null
  actor: unknown
}
```

- **A run's caller** is filled in by the app that started it, after checking the call's lease epoch, so a stale run's call never reaches the owning app (D8). Reins' `turnContext` builds it for Juno's turns, and for a human confirming a card, whose caller is the turn that proposed it.
- **An outside caller** is filled in by the gateway from the token and the MCP session: `client` is the `clientInfo.name` from `initialize`, and `sessionId` is the `Mcp-Session-Id`.
- `actor` stays for the existing audit and attribution (D30). An outside caller's actor is the token (`MCP token "Laptop Claude Code"`). It is never the human, so nothing an outside agent does counts as the human's approval.
- Outside callers have no project. A tool that needs one takes it as input, the way Juno's global sessions already do.
- `conversationId` is null outside a Reins conversation. Reins' own tools need one. Factory's refuse a call without one until step 4, because its audit and proposals are keyed by the conversation.

`@corral/app-tools` has an `onCall(record)` hook (`ToolHooks`, given to `appToolRoutes` or a local `ToolSource`), called with the tool, toolset, input, context, outcome and duration of every call the app answers, refused ones included, so an app can log calls with their caller. The wiki uses it for its query audit. Corral-wide logging isn't part of this.

## 4. The gateway

`McpGateway` in `apps/mcp-svc`, built like Stable and Reins:

- It will run embedded in the Factory server when `CORRAL_MCP_GATEWAY_URL` is unset (tests, the demo), and standalone as `apps/mcp-svc` otherwise, in `pnpm dev` and in Compose. Standalone, it attaches to Stable for the registry as an app with no runner code (`toolContract: null` in `app.hello`), which Stable drains no runner for.
- **Transport:** MCP over Streamable HTTP at `/mcp` (`routes()`), with the SDK's web-standard transport, so it mounts on any Hono app. Sessions are kept so a client's searches and reads can be tied together. Responses are plain JSON, not SSE, so Cloudflare's idle limit (D12) never cuts one off. A session unused for an hour is closed, and its client starts a new one.
- **Every request is authenticated** through `GatewayAuth.authenticate(request)`, so a revoked token stops working at once. A session belongs to the token that opened it; another token gets 403.
- **Listing:** on every `tools/list`, the token's toolsets as the toolbox has them then, each served with its own JSON Schema (the SDK's low-level `Server`), so an app that registers after a session opened is listed without a new one. A call is checked against the same list.
- **Calling:** through `AppToolbox.call` with the outside caller's context, and as actor `{ kind: 'external', tokenId, tokenName }`.
- **Confirm cards are refused.** A `maybe` call that comes back `confirm` returns an error saying what the card would have said and to do it from Corral. A tool that always takes one isn't listed.
- **Agents outside Corral only read Factory.** Factory's `factory.read` tools take an outside caller, with no conversation; a project-scoped one then needs its `project` argument, as in Juno's global conversations. Factory refuses every `factory.act` tool from outside, even for a token granted it. The actor is a fourth kind, `{ kind: 'external', tokenId, tokenName }` in `@corral/core`. D10 names no such actor, so it can't move a task. Activity shows its audited reads under the token's name, in no conversation.

### Authentication

A request needs two keys, checked independently:

1. **A Cloudflare Access service token** (`CF-Access-Client-Id` and `CF-Access-Client-Secret` headers). The gateway has its own tunnel hostname (`mcp.<domain>`), whose Access policy admits that service token rather than a browser login.
2. **A Corral token** (`Authorization: Bearer corral_…`).
   - Tokens are created in Settings → MCP with a name and the toolsets they grant. Each is shown once.
   - They're stored as a hash in `corral.mcp_tokens` (id, name, hash, toolsets, created, last used, revoked).
   - Settings lists tokens with when each was last used and by which client, and revokes them.

The Corral-token check sits behind one `authenticate(request) → caller | null` interface. OAuth 2.1, which the MCP spec defines and Claude Code supports, can replace it when Corral is hosted for more than one user. Neither key is a model-provider credential (D2).

A client connects with:

```sh
claude mcp add --transport http corral https://mcp.<domain>/mcp \
  --header "Authorization: Bearer corral_…" \
  --header "CF-Access-Client-Id: …" --header "CF-Access-Client-Secret: …"
```

## Order of the build

1. **`app-tools`:** `toolset` on tools, the new `AppToolContext` with `caller` and `toolsets`, the toolset check in `callTool`, the `onCall` hook. Reins fills in run callers. Existing tools get toolsets. **Done.**
2. **Registry:** `app.tools` and `tools` on the app protocol, `ToolRegistry` on the hub and the client, `AppToolbox.follow`. Factory registers `CORRAL_FACTORY_URL`, and `CORRAL_APP_TOOLS` goes. **Done.**
3. **Toolsets per role in Factory:** developers, designers and reviewers get other apps' tools beside their role tools, by toolset (`wiki.read`). **Done.**
4. **The gateway:** `McpGateway` in `apps/mcp-svc`, with the token check behind `GatewayAuth` and the confirm refusal; apps may attach to Stable without runner code. **Done.** Agents outside Corral only read Factory (§4).
5. **Tokens:** `corral.mcp_tokens` (migration 0072; the secret's hash, its last four characters, toolsets, when and by which client it last opened a session), `McpTokens` in the Factory server as the gateway's `GatewayAuth`, `GET /api/mcp` and `/api/mcp/tokens` (list, create, revoke), Settings → MCP, and the gateway at `/mcp` on the Factory server. `CORRAL_MCP_URL` says where clients connect; `pnpm dev` sets it to the server's `/mcp`. **Done.**
6. **Standalone:** `apps/mcp-svc` (port 4500) attaches to Stable as `mcp` with no runner code and opens the database for the tokens (`McpTokens` is in `@corral/mcp-gateway/tokens`, shared with the Factory server, which keeps Settings' endpoints). With `CORRAL_MCP_GATEWAY_URL` set the Factory server doesn't serve `/mcp`. `pnpm dev` and Compose start it; Compose publishes it on the host's loopback for the tunnel. Setting up the hostname, its Access policy and clients: [operations/mcp-clients.md](operations/mcp-clients.md). **Done.**

The living wiki (its sources, staging, librarian and query audit) builds on steps 1–3 and is designed separately.
