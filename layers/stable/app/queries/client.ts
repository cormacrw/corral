// A Stable API failure, with the service's error code when it sent one
// (`{ error: { code } }`, the same shape as Factory's). Pages tell failures
// apart with this; the transport stays in app/queries.
export class StableError extends Error {
  status: number
  code: string | null

  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function describeStableError(status: number, code: string | null): string {
  switch (code) {
    case 'runner_offline': return 'The machine is offline'
    case 'runner_online': return 'The machine is online. Stop it before forgetting it.'
    case 'not_found': return 'Not found'
    case null: return `Request failed (${status})`
    default: return `Request failed (${code})`
  }
}
