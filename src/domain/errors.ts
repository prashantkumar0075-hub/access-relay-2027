/** An error whose message is safe, and useful, to show to the person who hit it. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export const badInput = (message: string) => new AppError(400, 'bad_input', message)
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} was not found in this workspace.`)
export const forbidden = (code: string, message: string) => new AppError(403, code, message)
export const conflict = (code: string, message: string) => new AppError(409, code, message)
