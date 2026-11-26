# Connecting agents outside Corral (D37)

Agents outside Corral, such as Claude Code on your laptop, use Corral's tools through the **MCP gateway** (`apps/mcp-svc`, [mcp.md](../mcp.md)). A request needs two keys, checked independently:

1. **A Cloudflare Access service token**, which Cloudflare checks before the request reaches your home server.
2. **A Corral token** from Settings → MCP, which the gateway checks on every request. It grants only the toolsets you pick. Agents outside Corral can read Factory but not change it, and can't confirm anything.

## On your own machine (`pnpm dev`)

`pnpm dev` starts the gateway next to the server and prints its address (`MCP http://127.0.0.1:4500/mcp`; also `mcpUrl` in `.corral/dev.json`). No Cloudflare is involved:

1. Settings → MCP → **New token**: a name and the toolsets. Copy the token; it's shown once.
2. Run the command the dialog shows:

   ```sh
   claude mcp add --transport http corral http://127.0.0.1:4500/mcp \
     --header "Authorization: Bearer corral_…"
   ```

`pnpm dev:demo` has no separate gateway: the demo server serves `/mcp` itself.

## On the home server

The `mcp` service in `docker-compose.yml` publishes port 4500 on the host's loopback (`CORRAL_MCP_BIND_ADDRESS`, `CORRAL_MCP_PORT`), for the host's `cloudflared`. It is never published on the LAN.

### Once

1. **Choose the hostname**, e.g. `mcp.corral.example.com`. Give it its own hostname rather than a path on the web app's: its Access policy differs, since a browser login would turn MCP clients away.
2. **Set the address** in `.env` and redeploy, so Settings → MCP shows it:

   ```sh
   CORRAL_MCP_URL=https://mcp.corral.example.com/mcp
   ```

3. **Route the tunnel.** In Cloudflare Zero Trust, add a public hostname to the tunnel that serves the web app: `mcp.corral.example.com` → `http://localhost:4500`. With a locally managed tunnel, that's an ingress rule in `cloudflared`'s config, above the catch-all:

   ```yaml
   - hostname: mcp.corral.example.com
     service: http://localhost:4500
   ```

4. **Make a service token.** Zero Trust → Access → Service credentials → Service tokens → create one, e.g. "Corral MCP". Save its Client ID and Client Secret; the secret is shown once.
5. **Protect the hostname.** Zero Trust → Access → Applications → add a self-hosted application for `mcp.corral.example.com`, with one policy whose action is **Service Auth** and which includes that service token. Add no browser-login policy.

Cloudflare's dashboard moves things around; the names above may differ slightly. What matters is that the MCP hostname admits the service token, and only it.

### Each agent or machine

1. Settings → MCP → **New token**: name it for the machine and agent ("Laptop Claude Code"), and pick its toolsets. Copy the token.
2. Add the server to the client with all three headers:

   ```sh
   claude mcp add --transport http corral https://mcp.corral.example.com/mcp \
     --header "Authorization: Bearer corral_…" \
     --header "CF-Access-Client-Id: <service token client id>" \
     --header "CF-Access-Client-Secret: <service token client secret>"
   ```

   Other clients take the same URL and headers in their MCP settings.
3. `claude mcp list` should show `corral` as connected. Settings → MCP then shows the token as connected, and from which client.

One Corral token per machine lets you revoke one without touching the others. The service token can be shared by all of them; rotating it in Cloudflare cuts off every outside agent at once.

## Troubleshooting

| What the client gets | Why | What to do |
|---|---|---|
| 401, `A valid Corral token is required` | The Corral token is wrong, or was revoked | Make a new token in Settings → MCP |
| 403, or an HTML login page | Cloudflare Access turned it away | Check the CF-Access headers and that the application's policy is Service Auth with this service token |
| 502 or 530 from Cloudflare | The tunnel can't reach the gateway | `docker compose ps mcp`; check the ingress rule points at `http://localhost:4500` |
| A tool says it needs a human to confirm it | It would take a confirm card | Do it in Corral, or ask Juno there |
| A tool says agents outside Corral can only read Factory | It changes Factory | The same |
| `Session not found` | The gateway restarted, or the session was idle for an hour | Clients start a new session on their own |

The gateway's health is at `/api/health` on port 4500 (`stable: true` once it has reached Stable's registry).
