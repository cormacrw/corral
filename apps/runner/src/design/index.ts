import { DESIGN_APP, designAppMessageSchema, type DesignRunnerMessage } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import type { AgentRuntime } from '../stable/agent-runtime.ts'
import type { GitAuthor } from '../stable/config.ts'
import type { StableConnection } from '../stable/connection.ts'
import { buildCatalog } from './catalog.ts'
import { captureVersion, type Screenshotter } from './freeze.ts'
import { DesignSessions } from './sessions.ts'

export interface DesignConfig {
  roles: string[]
  dataDir: string
  gitAuthor?: GitAuthor | null
  // How a version's screenshots are taken (tests); agent-browser otherwise
  browser?: ((freezeId: string) => Screenshotter) | undefined
}

export function startDesign(connection: Pick<StableConnection, 'add'>, config: DesignConfig, runtimes: { get(id: string): AgentRuntime | undefined } = { get: () => undefined }) {
  if (!config.roles.includes('design')) return null

  const stop = new AbortController()
  const running = new Map<string, Promise<void>>()
  const pending = new Map<string, DesignRunnerMessage>()
  // A session turn's messages, in order, while Stable can't take them
  const queued: DesignRunnerMessage[] = []
  let compatible = true
  const sendInOrder = (message: DesignRunnerMessage) => {
    if (!compatible) return
    if (queued.length || !channel.send(message)) queued.push(message)
  }
  const sessions = new DesignSessions({ dataDir: config.dataDir, gitAuthor: config.gitAuthor ?? null, runtimes, send: sendInOrder })
  const channel = connection.add({
    app: DESIGN_APP,
    toolContract: DESIGN_CONTRACT,
    // Epoch zero identifies a disposable build. There is no branch lease.
    activeRuns: () => [...running.keys(), ...pending.keys()].map(runId => ({ runId, leaseEpoch: 0 })).concat(sessions.activeRuns()),
    onWelcome(reason) {
      compatible = !reason
      // An incompatible peer cannot consume old results. Keeping them in
      // activeRuns would prevent the runner draining for its update.
      if (!compatible) {
        queued.length = 0
        return pending.clear()
      }
      for (const [id, message] of pending) {
        if (channel.send(message)) pending.delete(id)
      }
      while (queued.length && channel.send(queued[0]!)) queued.shift()
      void sessions.worktrees().then(sessionIds => sendInOrder({ type: 'session.worktrees', sessionIds }))
    },
    onMessage(raw) {
      if (!compatible || stop.signal.aborted) return
      const parsed = designAppMessageSchema.safeParse(raw)
      if (!parsed.success) return
      const message = parsed.data
      if (message.type === 'turn.stop') return sessions.stop(message, message.reason)
      if (message.type === 'push.permission') return sessions.permission(message, message.commit, message.allowed)
      const job = message.job
      if (job.kind === 'session_turn') return sessions.start(job)
      if (job.kind === 'version_freeze') {
        const { freezeId } = job
        if (running.has(freezeId) || pending.has(freezeId)) return
        const done = captureVersion(job, stop.signal, config.browser?.(freezeId)).then((capture) => {
          const message: DesignRunnerMessage = { type: 'job.result', result: { kind: 'version_freeze', freezeId, capture } }
          running.delete(freezeId)
          if (compatible && !channel.send(message)) pending.set(freezeId, message)
        })
        running.set(freezeId, done)
        return
      }
      const { kind, buildId } = job
      if (running.has(buildId) || pending.has(buildId)) return
      const done = buildCatalog(config.dataDir, job, stop.signal).then((build) => {
        const message: DesignRunnerMessage = { type: 'job.result', result: { kind, buildId, build } }
        running.delete(buildId)
        if (compatible && !channel.send(message)) pending.set(buildId, message)
      })
      running.set(buildId, done)
    }
  })
  return {
    async shutdown() {
      stop.abort()
      await Promise.all([...running.values(), sessions.shutdown()])
    }
  }
}
