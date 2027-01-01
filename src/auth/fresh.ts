import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Request, RequestHandler } from 'express'

/**
 * SSOJet's ID token does not say when somebody signed in (`auth_time`), not even when
 * asked with `max_age`. So the server keeps its own proof: when it asks SSOJet for a new
 * sign-in (`prompt=login`), it signs the nonce of that request into a cookie. The nonce
 * comes back inside the verified ID token, so the two only match for that sign-in, and
 * the token's `iat` then says when it happened.
 */
const COOKIE = 'relay_fresh'
const MINUTES = 30 // ten to finish signing in, fifteen to use it, and some room

const proof = (key: string, nonce: string) => createHmac('sha256', key).update(`fresh sign-in\n${nonce}`).digest('base64url')

/** Goes in front of the SDK, and notes the nonce of every sign-in that was asked for afresh. */
export function noteFreshSignIn(keys: string[], secure: boolean): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' && req.path === '/auth/login' && req.query.prompt === 'login') {
      const redirect = res.redirect.bind(res) as (status: number, url: string) => void
      res.redirect = ((status: number, url: string) => {
        const nonce = new URL(url).searchParams.get('nonce')
        if (nonce) res.cookie(COOKIE, proof(keys[0]!, nonce), { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: MINUTES * 60_000 })
        redirect(status, url)
      }) as typeof res.redirect
    }
    next()
  }
}

/** Whether this server asked for the sign-in behind this session to be a new one. */
export function askedForFreshSignIn(req: Request, keys: string[]): boolean {
  const nonce = req.ssojet.user?.nonce
  const given = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1]
  if (typeof nonce !== 'string' || !given) return false
  return keys.some((key) => {
    const expected = proof(key, nonce)
    return expected.length === given.length && timingSafeEqual(Buffer.from(expected), Buffer.from(given))
  })
}
