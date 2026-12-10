import type { Hono } from 'hono'
import { StableAppClient } from './client.ts'
import type { AppPeer, AppSession, StableHub } from './hub.ts'

// An app running inside another app's process instead of on its own (D34):
// the demo and tests put every service in one. apps/demo-svc and the tests
// build each one with its service's embed function and hand it to Factory,
// which mounts its routes and runs its lifecycle with its own.
export interface EmbeddedApp {
  // Once at startup, before the listeners: recovery, and attaching to Stable
  init(): Promise<void>
  // Its timers
  start(): void
  // Its timers and its Stable link
  stop(): void
  // Its HTTP API, mounted at the root of the host's
  routes: Hono
}

// Where an embedded app reaches Stable: the hub in the same process, or the
// Stable service
export type StableAccess = { hub: Pick<StableHub, 'attach'> } | { url: string, appToken: string }

// Attaches an embedded app's peer to Stable, in process or over its link.
// Returns the link, which the app starts in init() and closes in stop().
export function attachToStable(stable: StableAccess, app: string, toolContract: string, side: { peer: AppPeer, embed(hub: Pick<StableHub, 'attach'>): unknown, link(session: AppSession): unknown }): StableAppClient | null {
  if ('hub' in stable) {
    side.embed(stable.hub)
    return null
  }
  const client = new StableAppClient(stable.url, { app, toolContract, token: stable.appToken, peer: side.peer })
  side.link(client)
  return client
}
