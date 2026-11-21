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

Apps already attach to Stable with `app.hello` (`packages/stable/src/protocol.ts`). The hello gains `tools: { url, catalogueHash } | null`:

- An embedded app gives no URL and is called in process, as `ToolSource { kind: 'local' }` is now.
- Stable keeps the latest entry per attached app and serves the list to apps at `GET /apps/tools` (app token).
- When an app's catalogue hash changes, Stable tells the other attached apps, so their `AppToolbox` caches refresh straight away instead of after their minute's TTL.
- `AppToolbox` takes its sources from Stable, and `CORRAL_APP_TOOLS` goes. An app that is down is left out, as now.

Stable still knows nothing about what the tools do. It holds a URL and a hash per app.

## 2. Toolsets

`AppTool` and `AppToolSpec` gain `toolset: string`, named `<app>.<area>`. For example:

| Toolset | Example tools |
|---|---|
| `factory.board.read` | `list_tasks`, `get_task` |
| `factory.tasks.write` | `create_task`, `update_task`, `move_task` |
| `stable.machines` | `stable_list_machines`, `stable_update_machine` |
| `wiki.read` | `wiki_search`, `wiki_read`, `wiki_list`, `wiki_feedback` |
| `wiki.curate` | the librarian's tools |

- **Runs:** the starting app picks the toolsets for each role, as config in that app. Reins gives Juno everything, as now. Factory gives developers and reviewers their own role tools plus `wiki.read`. The wiki gives its librarian `wiki.read` and `wiki.curate`.
- **Outside clients:** the token lists the toolsets it was granted.
- **Checked twice.** The caller decides which tools an agent is offered, and `callTool` refuses a call whose toolset isn't in the context's `toolsets`. A misconfigured caller still can't reach a tool it wasn't granted.

Factory's own role tools (`packages/contracts/src/tool-definitions.ts`) aren't app tools today. They stay as they are; a run's app tools are added beside them, as the PM's were.

## 3. Caller identity

`AppToolContext` becomes:

```ts
interface AppToolContext {
  caller:
    | { kind: 'run', app: string, runId: string, role: string, agentId: string | null }
    | { kind: 'external', tokenId: string, tokenName: string, client: string | null, sessionId: string }
  toolsets: string[]
  projectId: string | null
  conversationId: string | null
  actor: unknown
}
```

- **A run's caller** is filled in by the app that started it, after checking the call's lease epoch, so a stale run's call never reaches the owning app (D8). Reins and Factory already have everything they need for this.
- **An outside caller** is filled in by the gateway from the token and the MCP session: `client` is the `clientInfo.name` from `initialize`, and `sessionId` is the `Mcp-Session-Id`.
- `actor` stays for the existing audit and attribution (D30). An outside caller's actor is the token (`MCP token "Laptop Claude Code"`). It is never the human, so nothing an outside agent does counts as the human's approval.
- Outside callers have no project. A tool that needs one takes it as input, the way Juno's global sessions already do.

`@corral/app-tools` gains an `onCall(context, tool, input, outcome, ms)` hook on `appToolRoutes`, so an app can log calls with their caller. The wiki uses it for its query audit. Corral-wide logging isn't part of this.

## 4. The gateway

`packages/mcp-gateway`, built like Stable and Reins:

- It runs embedded in the Factory server when `CORRAL_MCP_GATEWAY_URL` is unset (tests, the demo), and standalone as `apps/mcp` otherwise, in `pnpm dev` and in Compose.
- **Transport:** MCP over Streamable HTTP at `/mcp`, using the SDK the runner already uses, with sessions, so a client's searches and reads can be tied together.
- **Listing:** the tools in the token's toolsets, from the registry, served from their JSON Schema as the runner does (`appTool` in `stable-runner/tool-server.ts`; that function moves to `@corral/app-tools` so both share it).
- **Calling:** through `AppToolbox.call` with the outside caller's context. Lookup and calling are the same code the starting apps use.
- **Confirm cards are refused.** An outside call to an `always` tool, or a `maybe` call that comes back `confirm`, returns an error saying what the card would have said and to do it from Corral. A tool that only ever confirms (`always`) is left out of an outside client's listing altogether.
- **Heartbeats:** the gateway's SSE stream sends heartbeats inside Cloudflare's 100-second idle limit (D12).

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

1. **`app-tools`:** `toolset` on tools, the new `AppToolContext` with `caller` and `toolsets`, the toolset check in `callTool`, the `onCall` hook, and `appTool` moved in from `stable-runner`. Reins and Factory fill in run callers. Existing tools get toolsets.
2. **Registry:** the `tools` field in `app.hello`, `GET /apps/tools`, and change notices. `AppToolbox` reads from Stable, and `CORRAL_APP_TOOLS` goes.
3. **Toolsets per role in Factory:** developers and reviewers get app tools beside their role tools. This step is useful before the wiki exists, for instance giving developers Stable's read tools.
4. **The gateway:** `packages/mcp-gateway`, embedded first, with the token check and the confirm refusal.
5. **Tokens:** the `corral.mcp_tokens` migration, Settings → MCP, last-used tracking.
6. **Standalone:** `apps/mcp`, `pnpm dev`, Compose, the tunnel hostname and its Access policy, and the client setup in `docs/operations/`.

The living wiki (its sources, staging, librarian and query audit) builds on steps 1–3 and is designed separately.
