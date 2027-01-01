import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { CallbackError, getAccessToken, requiresAuth, ssojet } from '@ssojet/express'
import express, { type ErrorRequestHandler, type Express, type Request, type RequestHandler } from 'express'
import type { AuthSetup } from '../auth/config.js'
import { askedForFreshSignIn, noteFreshSignIn } from '../auth/fresh.js'
import type { OrganisationAdminCheck } from '../auth/organisation.js'
import type { Store } from '../db/store.js'
import { AppError } from '../domain/errors.js'
import { publicKeyOf } from '../domain/ledger.js'
import { api } from './routes.js'

// Built code runs from dist/src, and a host such as Vercel runs it from src.
const PUBLIC = ['../../../public', '../../public'].map((p) => fileURLToPath(new URL(p, import.meta.url))).find((p) => existsSync(join(p, 'index.html')))!

export interface AppOptions {
  store: Store
  auth: AuthSetup
  /** Without it, no workspace can be linked to an SSOJet organisation. */
  isOrganisationAdmin?: OrganisationAdminCheck | null
  /** Shown as a banner when sign-in is the local practice provider. */
  practice?: boolean
  log?: (line: string) => void
}

export function createApp({ store, auth, isOrganisationAdmin = null, practice = false, log = console.error }: AppOptions): Express {
  const app = express()
  app.disable('x-powered-by')
  app.use(securityHeaders(auth.ready && auth.config.appBaseUrl.startsWith('https:')))

  app.get('/healthz', async (_req, res) => {
    await store.signingKey()
    res.json({ ok: true, signIn: auth.ready ? 'ready' : 'not configured' })
  })
  app.get('/api/setup', (_req, res) => {
    res.json({ ready: auth.ready, problems: auth.ready ? [] : auth.problems, practice })
  })

  // Public on purpose: anyone who is handed an evidence file can check who signed it.
  app.get('/evidence-key', async (_req, res) => void res.type('text/plain').send(publicKeyOf(await store.signingKey())))

  if (auth.ready) {
    const { sessionSecrets, appBaseUrl } = auth.config
    app.use(friendlyCallback, noteFreshSignIn(sessionSecrets, appBaseUrl.startsWith('https:')))
    app.use(
      ssojet({
        ...auth.config,
        // A server that follows OpenID Connect then adds auth_time. SSOJet does not, which is what fresh.ts is for.
        authorizationParams: (req) => (req.query.prompt === 'login' ? { max_age: '0' } : undefined),
        // Signing out changes something, so another site must not be able to trigger it with a link.
        logout: { allowGet: false },
        onError: (e) => log(`Sign-in failed: ${e instanceof CallbackError ? e.code : 'error'} ${describe(e)}`),
      }),
    )
    app.use('/api', requiresAuth(), noStore, sameOrigin(appBaseUrl), stillSignedIn, express.json({ limit: '16kb' }), api(store, isOrganisationAdmin, (req) => askedForFreshSignIn(req, sessionSecrets)))
  } else {
    app.use(['/api', '/auth'], (_req, _res, next) => next(new AppError(503, 'not_configured', 'Sign-in is not set up on this server yet.')))
  }

  app.use(express.static(PUBLIC, { index: false, maxAge: '1h', setHeaders: (res, path) => void (/\.woff2$/.test(path) && res.set('Cache-Control', 'public, max-age=31536000, immutable')) }))
  app.get(['/', '/join/:token', '/w/:workspace', '/w/:workspace/:page', '/w/:workspace/:page/:id'], (_req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: PUBLIC })
  })
  app.use((_req, _res, next) => next(new AppError(404, 'not_found', 'That page does not exist.')))
  app.use(errors(log))
  return app
}

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
}

/**
 * The session is a cookie, so SSOJet would only hear from us again at the next
 * sign-in. Asking for the access token renews it when it runs out. Someone who was
 * blocked in SSOJet fails that renewal, and so loses access here too.
 */
const stillSignedIn: RequestHandler = async (req, res, next) => {
  try {
    await getAccessToken(req, res)
    next()
  } catch (e) {
    // Only a clear refusal ends the session. An outage or a rate limit must not look like being signed out.
    const refused = e instanceof Error && /"invalid_grant"|no refresh token/.test(e.message)
    next(
      refused
        ? new AppError(401, 'session_over', 'Your sign-in has ended. Sign in again to continue.')
        : new AppError(503, 'sign_in_unavailable', 'SSOJet cannot be reached right now. Nothing was changed. Try again in a minute.'),
    )
  }
}

/** Refuses writes that another website started. */
function sameOrigin(appBaseUrl: string): RequestHandler {
  return (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    const site = req.get('sec-fetch-site')
    const origin = req.get('origin')
    const trusted = site === undefined ? origin === appBaseUrl : site === 'same-origin' && (origin === undefined || origin === 'null' || origin === appBaseUrl)
    if (!trusted) return next(new AppError(403, 'cross_site', 'This request did not come from Access Relay.'))
    if (!req.is('application/json')) return next(new AppError(415, 'not_json', 'Send JSON.'))
    next()
  }
}

/** The SDK answers a failed sign-in with JSON. A person in a browser gets the home page and a reason. */
const friendlyCallback: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' && req.path === '/auth/callback') {
    const cancelled = req.query.error === 'access_denied'
    res.json = () => {
      res.redirect(303, `/?problem=${cancelled ? 'cancelled' : 'sign-in'}`)
      return res
    }
  }
  next()
}

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

function securityHeaders(https: boolean): RequestHandler {
  return (_req, res, next) => {
    res.set({
      ...SECURITY_HEADERS,
      ...(https ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    })
    next()
  }
}

const describe = (e: unknown) => (e instanceof Error ? e.message.replace(/[\r\n]+/g, ' ').slice(0, 300) : 'unknown')

function errors(log: (line: string) => void): ErrorRequestHandler {
  return (e: unknown, req: Request, res, next) => {
    if (res.headersSent) return next(e)
    let known: AppError
    if (e instanceof AppError) known = e
    else if (isBodyError(e)) known = new AppError(e.status, 'bad_input', e.status === 413 ? 'That is too much text.' : 'The request could not be read.')
    else {
      const ref = randomUUID().slice(0, 8)
      log(`[${ref}] ${req.method} ${req.path}: ${describe(e)}`)
      known = new AppError(500, 'server', `Something went wrong here, and nothing was changed. Reference ${ref}.`)
    }
    if (req.method === 'GET' && req.path.startsWith('/auth/')) {
      res.redirect(303, '/?problem=unavailable')
      return
    }
    res.status(known.status).json({ error: known.code, message: known.message })
  }
}

function isBodyError(e: unknown): e is { status: number; type: string } {
  return typeof e === 'object' && e !== null && 'type' in e && 'status' in e && typeof e.status === 'number' && e.status < 500
}
