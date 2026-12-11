import { AsyncLocalStorage } from 'node:async_hooks'

export interface RequestQueryTiming {
  queryCount: number
  dbTimeMs: number
  route(): string
}

export const requestQueryTiming = new AsyncLocalStorage<RequestQueryTiming>()

export const DEFAULT_SLOW_QUERY_MS = 200

async function timeQuery<T>(sql: string, slowQueryMs: number, run: () => Promise<T>): Promise<T> {
  const request = requestQueryTiming.getStore()
  const start = performance.now()
  try {
    return await run()
  } finally {
    const durationMs = performance.now() - start
    if (request) {
      request.queryCount++
      request.dbTimeMs += durationMs
    }
    if (durationMs > slowQueryMs) {
      console.warn('Slow database query', {
        sql,
        durationMs: Number(durationMs.toFixed(3)),
        ...(request ? { route: request.route() } : {})
      })
    }
  }
}

// Drizzle calls the promise-based driver API. Preserve the real receiver for
// driver internals, and wrap acquired transaction clients as well as the pool.
// Postgres only takes bare table names after FOR UPDATE OF, and Drizzle
// writes them with their schema since tables moved into app schemas (D35).
// The table is still the one the query names, so dropping the schema there
// changes nothing else.
const LOCKING_TABLES = /\b(for (?:no key update|key share|update|share) of )((?:"[a-z_][a-z0-9_]*"\.)?"[a-z_][a-z0-9_]*"(?:\s*,\s*(?:"[a-z_][a-z0-9_]*"\.)?"[a-z_][a-z0-9_]*")*)/gi

export function unqualifyLocking(text: string): string {
  return text.replace(LOCKING_TABLES, (_, clause: string, tables: string) =>
    clause + tables.replace(/"[a-z_][a-z0-9_]*"\."([a-z_][a-z0-9_]*)"/g, '"$1"'))
}

export function timedDriver<T extends object>(client: T, slowQueryMs: number): T {
  return new Proxy(client, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== 'function') return value
      if (key === 'query') {
        return (raw: string | { text: string }, ...args: unknown[]) => {
          const query = typeof raw === 'string'
            ? unqualifyLocking(raw)
            : Object.getPrototypeOf(raw) === Object.prototype
              ? { ...raw, text: unqualifyLocking(raw.text) }
              : Object.assign(raw, { text: unqualifyLocking(raw.text) })
          return timeQuery(typeof query === 'string' ? query : query.text, slowQueryMs, () => value.call(target, query, ...args))
        }
      }
      if (key === 'connect') {
        return async (...args: unknown[]) => {
          const connected = await value.call(target, ...args)
          return connected && typeof connected === 'object' ? timedDriver(connected, slowQueryMs) : connected
        }
      }
      if (key === 'transaction') {
        return (callback: (tx: object) => unknown, ...args: unknown[]) => value.call(
          target, (tx: object) => callback(timedDriver(tx, slowQueryMs)), ...args
        )
      }
      return value.bind(target)
    }
  })
}
