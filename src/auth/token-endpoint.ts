/**
 * The SSOJet SDK identifies the app twice when it asks for tokens: in the Basic
 * header and as `client_id` in the body. A server may refuse that with
 * `invalid_client`, since RFC 6749 section 2.3 allows one method per request.
 * This wrapper then asks once more with the Basic header alone.
 *
 * It touches only POST requests to our own SSOJet domain that were already refused
 * with exactly that error. Every other request goes through unchanged.
 */
export function tolerantFetch(domain: string, send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await send(input, init)
    if (response.status !== 401 || init?.method !== 'POST' || typeof init.body !== 'string') return response
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol !== 'https:' || url.host !== domain) return response
    const params = new URLSearchParams(init.body)
    if (!params.has('client_id') || !params.has('grant_type') || !new Headers(init.headers).has('authorization')) return response
    const reply = (await response.clone().json().catch(() => null)) as { error?: unknown } | null
    if (reply?.error !== 'invalid_client') return response
    params.delete('client_id')
    return send(input, { ...init, body: params.toString() })
  }
}
