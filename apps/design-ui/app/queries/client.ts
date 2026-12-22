import { HttpError } from '#layers/ui/app/lib/http'

// A Design API failure, with the service's error code when it sent one.
// Pages tell failures apart with this; the transport stays in app/queries.
export class DesignError extends HttpError {
  constructor(status: number, code: string | null, message: string) {
    super(status, message, code)
  }
}
