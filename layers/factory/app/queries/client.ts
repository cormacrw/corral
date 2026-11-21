import type { ApiErrorBody } from '@corral/contracts'

// An API failure, with the server's structured error when there is one. Pages
// tell failures apart with this; the transport itself stays in app/queries.
export class ApiError extends Error {
  status: number
  body: ApiErrorBody['error'] | null

  constructor(status: number, body: ApiErrorBody['error'] | null, message: string) {
    super(message)
    this.status = status
    this.body = body
  }
}

// The server refused a move because the task lacks what Ready needs; the
// error's message says what
export const refusedNotReady = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.body?.code === 'transition_rejected' && e.body.reason.code === 'not_ready'

// What to say beside the prefix field when another project already has it
export const prefixTaken = (e: unknown): string | null =>
  e instanceof ApiError && e.body?.code === 'conflict' && e.body.constraint?.includes('prefix') ? 'Another project uses this prefix.' : null

// The shared client and its defaults live in the ui layer, for every module
export { createQueryClient } from '#layers/ui/app/lib/query-client'
