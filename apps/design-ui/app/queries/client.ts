import { HttpError } from '#layers/ui/app/lib/http'

// A Design API failure, with the service's error code and message when it sent them
export class DesignError extends HttpError {
  constructor(status: number, code: string | null, message: string) {
    super(status, message, code)
  }
}
