// A Library API failure, with the service's error code and message when it
// sent them. Pages tell failures apart with this; the transport stays in app/queries.
export class LibraryError extends Error {
  status: number
  code: string | null

  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
