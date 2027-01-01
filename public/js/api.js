/** Errors carry the server's own sentence, which is written for the person reading it. */
export class ApiError extends Error {
  constructor(code, message, status) {
    super(message)
    this.code = code
    this.status = status
    this.offline = status === 0
  }
}

// One request at a time: renewing a sign-in changes the cookie, and two renewals could collide.
let queue = Promise.resolve()

function inTurn(work) {
  const run = queue.then(work)
  queue = run.catch(() => {})
  return run
}

export const get = (path) => inTurn(() => call(path))

export const post = (path, body = {}, key = crypto.randomUUID()) =>
  inTurn(() => call(path, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) }))

async function call(path, options, again = false) {
  let response
  try {
    response = await fetch(`/api${path}`, { ...options, signal: AbortSignal.timeout(20_000) })
  } catch {
    throw new ApiError('offline', 'Access Relay could not be reached. What you typed is still here, so you can try again.', 0)
  }
  const data = await response.json().catch(() => null)
  if (response.ok) return data
  // Another tab may have just renewed the sign-in. The browser has the new cookie by now, so try once more.
  if (response.status === 401 && data?.error === 'session_over' && !again) return call(path, options, true)
  if (response.status === 401) dispatchEvent(new CustomEvent('signed-out'))
  throw new ApiError(data?.error ?? 'server', data?.message ?? 'Something went wrong here. Try again.', response.status)
}
