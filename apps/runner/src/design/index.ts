import { DESIGN_APP, designAppMessageSchema, type DesignRunnerMessage } from '@corral/contracts'
import { DESIGN_CONTRACT } from '@corral/contracts/design-contract'
import type { StableConnection } from '../stable/connection.ts'
import { buildCatalog } from './catalog.ts'

export function startDesign(connection: Pick<StableConnection, 'add'>, config: { roles: string[], dataDir: string }) {
  if (!config.roles.includes('design')) return null

  const stop = new AbortController()
  const running = new Map<string, Promise<void>>()
  const pending = new Map<string, DesignRunnerMessage>()
  let compatible = true
  const channel = connection.add({
    app: DESIGN_APP,
    toolContract: DESIGN_CONTRACT,
    // Epoch zero identifies a disposable build. There is no branch lease.
    activeRuns: () => [...running.keys(), ...pending.keys()].map(runId => ({ runId, leaseEpoch: 0 })),
    onWelcome(reason) {
      compatible = !reason
      // An incompatible peer cannot consume old results. Keeping them in
      // activeRuns would prevent the runner draining for its update.
      if (!compatible) return pending.clear()
      for (const [id, message] of pending) {
        if (channel.send(message)) pending.delete(id)
      }
    },
    onMessage(raw) {
      if (!compatible || stop.signal.aborted) return
      const parsed = designAppMessageSchema.safeParse(raw)
      if (!parsed.success || parsed.data.type !== 'job.request') return
      const job = parsed.data.job
      if (job.kind !== 'catalog_build') return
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
      await Promise.all(running.values())
    }
  }
}
