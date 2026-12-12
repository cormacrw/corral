import type { ApiErrorBody } from '@corral/contracts'
import { transitionReason } from '@corral/core'
import { HttpError } from '#layers/ui/app/lib/http'

// An API failure, with the server's structured error when there is one. Pages
// tell failures apart with this; the transport itself stays in app/queries.
export class ApiError extends HttpError<ApiErrorBody['error']> {
  constructor(status: number, body: ApiErrorBody['error'] | null, message: string) {
    super(status, message, body?.code ?? null, body)
  }
}

// What a failure says, from the server's error. Reins' client uses it too:
// its server answers errors in the same shape.
export function describeApiError(status: number, error: ApiErrorBody['error'] | null): string {
  if (!error) return `Request failed (${status})`
  switch (error.code) {
    case 'not_found': return 'Not found'
    case 'runner_offline': return 'The runner is offline'
    case 'corral_updating': return 'Corral is updating; try again in a few minutes'
    case 'run_not_live': return error.reason
    case 'invalid_input': {
      // The first issue says what to fix, e.g. "The image is over 2 MB"
      const first = Array.isArray(error.issues) ? (error.issues[0] as { message?: unknown } | undefined)?.message : undefined
      return typeof first === 'string' ? first : 'Some of the input is invalid'
    }
    case 'forbidden': return 'Only a human can do that'
    case 'conflict': return error.constraint ? `Conflict: ${error.constraint.replaceAll('_', ' ')}` : 'Conflict'
    case 'transition_rejected': return transitionReason(error.reason)
    case 'invalid_dependencies': return `Invalid dependencies: ${JSON.stringify(error.problems)}`
    case 'plan_not_approvable': return error.problems.map(p => p.message).join(' ')
    case 'no_pull_request': return 'This task has no pull request yet'
    case 'pull_request_unavailable': return `GitHub couldn't return PR #${error.number}: ${error.message}`
    default: return `Request failed (${status})`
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
