import { HttpError } from '#layers/ui/app/lib/http'

// A Library API failure, with the service's error code and message when it
// sent them. Pages tell failures apart with this; the transport stays in app/queries.
export class LibraryError extends HttpError {
  constructor(status: number, code: string | null, message: string) {
    super(status, message, code)
  }
}
