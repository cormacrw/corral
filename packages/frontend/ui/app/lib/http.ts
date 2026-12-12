// Shared HTTP transport and error base for every module's API client.
// Module clients layer their own endpoint types, base URL and error copy on top.
export class HttpError<TBody = unknown> extends Error {
  status: number
  code: string | null
  body: TBody | null

  constructor(status: number, message: string, code: string | null = null, body: TBody | null = null) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
}

export function interpolatePath(pattern: string, params?: Record<string, string | number>): string {
  if (!params) return pattern
  return pattern.replaceAll(/:(\w+)/g, (_, name: string) => encodeURIComponent(String(params[name]!)))
}

export function buildQueryString(query?: Record<string, unknown>): string {
  if (!query) return ''
  const entries = Object.entries(query).flatMap(([name, value]) => value === undefined ? [] : [[name, String(value)]])
  return entries.length ? new URLSearchParams(entries).toString() : ''
}

export interface RequestJsonOptions {
  method: string
  body?: unknown
  keepalive?: boolean
  onUnexpected: (status: number) => Error
  onError: (status: number, data: unknown) => Error
}

export async function requestJson<T>(url: string, { method, body, keepalive, onUnexpected, onError }: RequestJsonOptions): Promise<T> {
  // Multipart uploads let the browser set the boundary; blobs use their own type.
  const headers: Record<string, string> = body === undefined || body instanceof FormData
    ? {}
    : { 'content-type': body instanceof Blob ? body.type : 'application/json' }
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : body instanceof Blob || body instanceof FormData ? body : JSON.stringify(body),
    keepalive
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // A page from something in front of the service, such as a proxy
    if (res.ok) throw onUnexpected(res.status)
  }
  if (!res.ok) throw onError(res.status, data)
  return data as T
}
