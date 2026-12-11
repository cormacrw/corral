import type { Server } from 'node:http'
import type { Hono } from 'hono'

// Shared standalone-service helpers (process lifecycle, HTTP listener
// startup/drain, and environment parsing). Knows no app.

export type HttpServe = (
  options: { fetch: Hono['fetch'], hostname: string, port: number },
  listeningListener?: (info: { address: string, port: number }) => void
) => unknown

export interface HttpListener {
  server: Server
  url: string
  close(drainMs?: number): Promise<void>
}

export async function listenHttp(serve: HttpServe, app: Hono, host: string, port: number): Promise<HttpListener> {
  return new Promise<HttpListener>((resolve, reject) => {
    const onError = (error: Error) => reject(error)
    const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
      server.off('error', onError)
      const shown = info.address.includes(':') ? `[${info.address}]` : info.address
      resolve({ server, url: `http://${shown}:${info.port}`, close: drainMs => closeHttp(server, drainMs) })
    }) as Server
    server.once('error', onError)
  })
}

export function closeHttp(server: Server, drainMs = 2000): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') server.closeAllConnections()
      finish()
    }, drainMs)
    timer.unref()
    server.close(finish)
    if ('closeIdleConnections' in server && typeof server.closeIdleConnections === 'function') server.closeIdleConnections()
  })
}

export function runService(start: () => Promise<{ stop(): Promise<void> }>): void {
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection', reason)
  })
  start().then((running) => {
    let stopping = false
    const shutdown = () => {
      if (stopping) return
      stopping = true
      let code = 0
      const forced = setTimeout(() => process.exit(1), 5000)
      forced.unref()
      void running.stop()
        .catch((error: unknown) => {
          code = 1
          console.error('Shutdown failed', error)
        })
        .finally(() => {
          clearTimeout(forced)
          process.exit(code)
        })
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown)
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}

export function requiredEnv(env: NodeJS.ProcessEnv, name: string, why: string): string {
  const value = env[name]?.trim()
  if (!value) throw new Error(`${name} is required (${why})`)
  return value
}

export function parsePortEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, allowZero = false): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const port = Number(raw)
  const min = allowZero ? 0 : 1
  if (!Number.isInteger(port) || port < min || port > 65535) throw new Error(`${name} must be a port (${min}–65535)`)
  return port
}

export function parseNonNegativeIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number of 0 or more`)
  return n
}
