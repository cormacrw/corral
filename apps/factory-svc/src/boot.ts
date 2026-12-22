import type { Actor } from '@corral/core'
import type { AppDeps } from './app.ts'
import { ensureAgents, ensureOwner } from './bootstrap.ts'
import { startServer, type RunningServer } from './server.ts'
import { createServices, type ServiceOptions, type Services } from './services.ts'

interface BootOptions extends ServiceOptions {
  // A runner-only listener never mounts the API (D25)
  listeners?: { host: string, port: number, runnerOnly?: boolean | undefined }[]
  runnerToken?: string | undefined
  // The orchestrator's timers. Tests and the demo seed run passes themselves.
  start?: boolean
}

export interface Booted {
  deps: AppDeps
  services: Services
  actor: Actor
  servers: RunningServer[]
  // Everything but the database, which the caller opened
  stop(): Promise<void>
}

// Starting the server, the same way for the real one (main.ts), tests
// (test-app.ts) and the demo seed (demo/harness.ts)
export async function boot(options: BootOptions): Promise<Booted> {
  const { listeners = [], runnerToken, start = false, ...serviceOptions } = options
  const { appToken } = options
  await ensureAgents(options.db)
  const actor = await ensureOwner(options.db)
  const services = createServices(serviceOptions, actor)
  const deps: AppDeps = { db: options.db, events: options.events, actor, ...services }
  const servers: RunningServer[] = []
  const stop = async () => {
    services.orchestrator.stop()
    services.reins?.stop()
    services.library?.stop()
    services.design?.stop()
    services.stableLink?.close()
    services.runner.disconnect()
    await Promise.allSettled([
      services.inboxMessages.stop(),
      services.releaseNotes.stop(),
      services.guides.idle(),
      services.gateway?.close(),
      ...servers.map(server => server.close()),
      services.performance.stop()
    ])
  }
  try {
    // Before the listeners: a runner connecting sooner could start work while
    // Corral is stopped
    await services.orchestrator.init()
    await services.reins?.init()
    await services.library?.init()
    await services.design?.init()
    // Before the listeners, for the same reason; Stable holds runners back
    // until this server has reconciled them
    services.stableLink?.start()
    await services.runner.embedded?.enrollment?.load()
    for (const listener of listeners) servers.push(await startServer(deps, { ...listener, runnerToken, appToken, stableLinked: !!services.stableLink }))
  } catch (error) {
    await stop()
    throw error
  }
  if (start) {
    services.orchestrator.start()
    services.reins?.start()
    services.library?.start()
    services.design?.start()
  }
  return { deps, services, actor, servers, stop }
}
