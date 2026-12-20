import type { UpgradeWebSocket } from 'hono/ws'
import { appToolRoutes, parseBearerHeader } from '@corral/app-tools'
import { Hono } from 'hono'
import { sharedTokenMatches, type Enrollment } from './enrollment.ts'
import { RunnerOffline, RunnerOnline, type AppSession, type StableHub, type RunnerAuth } from './hub.ts'
import { APPS_PATH, appToStableSchema, protocolMessageType, RUNNER_PATH, STABLE_CLOSE_CODES, STABLE_PROTOCOL_VERSION, type StableToApp } from '@corral/stable-protocol/protocol'
import type { JoinToken } from '@corral/stable-protocol/status'
import { stableTools } from './tools.ts'

export interface StableHttpOptions {
  hub: StableHub
  enrollment: Enrollment | null
  // All runners may share one token (D25); enrolled machines have their own
  runnerToken?: string | undefined
  // Apps attach over /apps only with this token. Without one, /apps isn't served.
  appToken?: string | undefined
  // The runner-only listener: only /runner and /runner/version, and every
  // runner must authenticate
  runnerOnly?: boolean | undefined
  // What the join commands tell a new machine to dial
  joinUrl?: string | undefined
  // The repository a new machine clones to build its runner
  repositoryUrl?: string | undefined
}

// Stable's routes on any Hono app: the runner socket, the app socket and the
// /api/stable API. The standalone service (apps/stable-svc) and a Factory server
// with Stable embedded (tests, the demo) both mount them.
// Registering reads nothing from `options` but its flags, so a caller may
// pass a hub that only exists once the routes are used.
export function mountStable(root: Hono, upgradeWebSocket: UpgradeWebSocket, options: StableHttpOptions): void {
  // Host updaters read the release target here (D16, D25), with the shared
  // token or their machine's credential when runners must authenticate
  root.get(`${RUNNER_PATH}/version`, (context) => {
    const auth = authenticate(context.req.header('authorization'), options)
    if (!auth || auth.kind === 'join') return context.json({ error: 'unauthorized' }, 401)
    return context.json({ commit: options.hub.commit, protocol: STABLE_PROTOCOL_VERSION })
  })

  root.get(RUNNER_PATH, upgradeWebSocket((context) => {
    const auth = authenticate(context.req.header('authorization'), options)
    let connection: ReturnType<StableHub['connect']> | null = null
    return {
      onOpen: (_event, ws) => {
        if (!auth) {
          console.warn('Runner authentication rejected: missing or invalid runner token')
          ws.close(STABLE_CLOSE_CODES.token, 'Missing or invalid runner token')
          return
        }
        connection = options.hub.connect({ send: data => ws.send(data), close: (code, reason) => ws.close(code, reason) }, auth)
      },
      onMessage: (event) => {
        void connection?.onMessage(String(event.data))
      },
      onClose: () => {
        connection?.onClose()
      }
    }
  }))

  if (options.runnerOnly) return

  if (options.appToken) {
    const appToken = options.appToken
    root.get(APPS_PATH, upgradeWebSocket((context) => {
      const hub = options.hub
      const allowed = sharedTokenMatches(context.req.header('authorization'), appToken)
      let session: AppSession | null = null
      let stopTools: (() => void) | null = null
      const pending = new Map<string, () => void>()
      return {
        onOpen: (_event, ws) => {
          if (!allowed) ws.close(STABLE_CLOSE_CODES.token, 'Missing or invalid app token')
        },
        onMessage: (event, ws) => {
          let decoded: unknown
          try {
            decoded = JSON.parse(String(event.data))
          } catch {
            return
          }
          const parsed = appToStableSchema.safeParse(decoded)
          if (!parsed.success) {
            console.warn(`App protocol error (app → Stable, ${protocolMessageType(decoded)}): ${parsed.error.message}`)
            return
          }
          const message = parsed.data
          const send = (out: StableToApp) => {
            if (ws.readyState !== 1) return false
            try {
              ws.send(JSON.stringify(out))
              return true
            } catch {
              return false
            }
          }
          if (message.type === 'app.hello') {
            if (session || !allowed) return
            if (message.protocol !== STABLE_PROTOCOL_VERSION) {
              ws.close(STABLE_CLOSE_CODES.protocol, JSON.stringify({ protocol: STABLE_PROTOCOL_VERSION, commit: hub.commit }))
              return
            }
            send({ type: 'app.welcome', commit: hub.commit, protocol: STABLE_PROTOCOL_VERSION })
            let connections = 0
            session = hub.attach(message.app, message.toolContract, {
              runnerConnected: (runnerId, activeRuns) => new Promise<void>((resolve) => {
                const connection = ++connections
                const key = `${runnerId}:${connection}`
                // An app that doesn't answer mustn't hold a runner back for good
                const timer = setTimeout(() => {
                  pending.delete(key)
                  resolve()
                }, 30_000)
                pending.set(key, () => {
                  clearTimeout(timer)
                  resolve()
                })
                send({ type: 'runner.connected', runnerId, connection, activeRuns })
              }),
              runnerHeartbeat: (runnerId, activeRuns, sentAt) => {
                send({ type: 'runner.heartbeat', runnerId, activeRuns, ...(sentAt !== undefined && { sentAt }) })
              },
              runnerDisconnected: (runnerId) => {
                send({ type: 'runner.disconnected', runnerId })
              },
              message: (runnerId, payload) => send({ type: 'message', runnerId, message: payload }),
              status: (status) => {
                send({ type: 'status', status })
              }
            })
            // The registry: now, and whenever an app's tools change (D37)
            send({ type: 'tools', apps: hub.tools() })
            stopTools = hub.onTools((apps) => {
              send({ type: 'tools', apps })
            })
            return
          }
          if (!session) return
          switch (message.type) {
            case 'send':
              session.send(message.runnerId, message.message)
              return
            case 'in-use':
              session.setInUse(new Map(Object.entries(message.counts)))
              return
            case 'drain':
              try {
                session.drain(message.runnerId, message.updateRequested)
              } catch {
                // Offline: nothing to drain
              }
              return
            case 'runner.reconciled': {
              const key = `${message.runnerId}:${message.connection}`
              pending.get(key)?.()
              pending.delete(key)
              return
            }
            case 'app.tools':
              session.registerTools(message.tools)
          }
        },
        onClose: () => {
          for (const done of pending.values()) done()
          stopTools?.()
          session?.detach()
        }
      }
    }))
  }

  root.route('/api/stable', stableApi(options))
  // Stable's tools for the Plan agent, for apps holding the app token (D35)
  if (options.appToken) root.route('/api/agent-tools', appToolRoutes('stable', () => stableTools(options.hub), options.appToken))
}

// The API the Stable module of the web app uses
export function stableApi(options: StableHttpOptions): Hono {
  const api = new Hono()
  api.get('/status', context => context.json(options.hub.status()))
  for (const action of ['pause', 'resume'] as const) {
    api.post(`/machines/:id/${action}`, async (context) => {
      try {
        return context.json(await options.hub[action](context.req.param('id')))
      } catch (error) {
        if (error instanceof RunnerOffline) return context.json({ error: { code: 'not_found' } }, 404)
        throw error
      }
    })
  }
  api.post('/runners/:runnerId/update', (context) => {
    try {
      return context.json(options.hub.drain(context.req.param('runnerId'), true))
    } catch (error) {
      if (error instanceof RunnerOffline) return context.json({ error: { code: error.code } }, 503)
      throw error
    }
  })
  api.delete('/runners/:runnerId', (context) => {
    try {
      options.hub.forget(context.req.param('runnerId'))
      return context.body(null, 204)
    } catch (error) {
      if (error instanceof RunnerOnline) return context.json({ error: { code: error.code } }, 409)
      throw error
    }
  })
  api.post('/join-tokens', async (context) => {
    const enrollment = options.enrollment
    if (!enrollment) return context.json({ error: { code: 'enrollment_unavailable' } }, 409)
    const raw = await context.req.json().catch(() => null)
    const body = raw && typeof raw === 'object' ? raw as { name?: unknown } : {}
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : null
    const { token, expiresAt } = enrollment.issue(name)
    return context.json({ token, expiresAt, commands: joinCommands(token, name, options) } satisfies JoinToken, 201)
  })
  return api
}

// The commands that add a machine with a join token (docs/stable.md)
export function joinCommands(token: string, name: string | null, options: Pick<StableHttpOptions, 'joinUrl' | 'repositoryUrl'>): JoinToken['commands'] {
  const url = options.joinUrl ?? 'http://<stable-host>:4200'
  const args = `--url ${quote(url)} --token ${quote(token)}${name ? ` --name ${quote(name)}` : ''}`
  const repository = options.repositoryUrl ?? 'https://github.com/cormacrw/corral.git'
  return {
    // A machine with Docker that already has a checkout
    docker: `scripts/deploy/join.sh ${args}`,
    // A fresh Linux or WSL2 machine with Docker and git
    linux: `git clone ${quote(repository)} ~/corral && cd ~/corral && scripts/deploy/join.sh ${args}`
  }
}

function quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

function authenticate(header: string | undefined, options: StableHttpOptions): RunnerAuth | null {
  if (options.runnerToken && sharedTokenMatches(header, options.runnerToken)) return { kind: 'shared' }
  const bearer = parseBearerHeader(header)
  const enrolled = bearer && options.enrollment ? options.enrollment.check(bearer) : null
  if (enrolled) return enrolled
  // Without a shared token the internal listener stays open to the local runner
  // on the private network (D12); the external one always needs a credential.
  // A runner that presents one Stable doesn't know (a forgotten machine, a used
  // join token) is refused even there.
  if (!options.runnerToken && !options.runnerOnly && !header) return { kind: 'open' }
  return null
}
