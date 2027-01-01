import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { PERSONAS, PRACTICE_DOMAIN, practiceAdmin, startPracticeProvider, type PracticeProvider } from '../demo/practice-provider.js'
import { newSessionKey, readAuthConfig } from '../src/auth/config.js'
import { tolerantFetch } from '../src/auth/token-endpoint.js'
import type { Database } from '../src/db/database.js'
import { Store } from '../src/db/store.js'
import { checkEvidence } from '../src/domain/ledger.js'
import { createApp, SECURITY_HEADERS } from '../src/http/app.js'
import { openDatabase } from './helpers.js'

/** The whole app over HTTP, signed in through the real SSOJet SDK against the practice provider. */
const realFetch = globalThis.fetch
let db: Database
let server: Server
let provider: PracticeProvider
let base = ''
const logs: string[] = []

before(async () => {
  db = await openDatabase()
  const app = { current: null as ReturnType<typeof createApp> | null }
  const { createServer } = await import('node:http')
  server = createServer((req, res) => app.current!(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://localhost:${(server.address() as { port: number }).port}`
  const secret = newSessionKey()
  provider = await startPracticeProvider({ id: 'test-app', secret, redirectUri: `${base}/auth/callback` }, 0, [...PERSONAS, { ...PERSONAS[1]!, id: 'rohan2', email: 'rohan2@brightlane.example' }])
  globalThis.fetch = tolerantFetch(PRACTICE_DOMAIN, provider.fetch(realFetch))
  app.current = createApp({
    store: new Store(db),
    auth: { ready: true, config: { domain: PRACTICE_DOMAIN, clientId: 'test-app', clientSecret: secret, appBaseUrl: base, sessionSecrets: [newSessionKey()] } },
    isOrganisationAdmin: practiceAdmin,
    log: (line) => void logs.push(line),
  })
})
beforeEach(() => {
  Object.assign(provider.options, { refuseBodyClientId: false, tokenOutage: false, accessTokenSeconds: 3600, extraClaims: {} })
  provider.requests.length = 0
})
after(async () => {
  globalThis.fetch = realFetch
  server.closeAllConnections()
  server.close()
  await provider.close()
  await db.close()
})

/** A browser, as far as cookies and redirects go. */
class Browser {
  readonly jar = new Map<string, string>()

  async go(path: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(path, base)
    const own = url.origin === base
    const headers = new Headers(init.headers)
    if (own && this.jar.size) headers.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const res = await realFetch(url, { ...init, headers, redirect: 'manual' })
    if (own) {
      for (const line of res.headers.getSetCookie()) {
        const [pair = '', ...attributes] = line.split(';')
        const at = pair.indexOf('=')
        const gone = attributes.some((a) => /expires=thu, 01 jan 1970/i.test(a))
        if (gone) this.jar.delete(pair.slice(0, at))
        else this.jar.set(pair.slice(0, at), pair.slice(at + 1))
      }
    }
    return res
  }

  async signIn(persona: string, returnTo = '/', again = false): Promise<Response> {
    const start = await this.go(`/auth/login?returnTo=${encodeURIComponent(returnTo)}${again ? '&prompt=login' : ''}`)
    const authorize = new URL(start.headers.get('location')!)
    authorize.searchParams.set('persona', persona)
    const back = await this.go(authorize.toString())
    return this.go(back.headers.get('location')!)
  }

  async get(path: string) {
    const res = await this.go(`/api${path}`)
    return { status: res.status, body: (await res.json()) as any, headers: res.headers }
  }

  async post(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
    const res = await this.go(`/api${path}`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: base, 'idempotency-key': randomUUID(), ...headers },
    })
    return { status: res.status, body: (await res.json()) as any, headers: res.headers }
  }
}

const signedIn = async (persona: string) => {
  const b = new Browser()
  assert.equal((await b.signIn(persona)).status, 302)
  return b
}
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString()

test('two companies run a handover end to end through SSOJet sign-in', async () => {
  const asha = await signedIn('asha')
  const meera = await signedIn('meera')
  const A = `/workspaces/${(await asha.post('/workspaces', { name: 'Brightlane' })).body.id}`
  const C = `/workspaces/${(await meera.post('/workspaces', { name: 'Kestrel Foods' })).body.id}`
  const { code } = (await asha.post(`${A}/companies/code`)).body
  assert.equal((await meera.post(`${C}/companies/join`, { code })).body.partner, 'Brightlane')
  const connectionId = (await asha.get(`${A}/companies`)).body.companies[0].id
  const personId = (await asha.post(`${A}/people`, { name: 'Kavya Iyer', title: 'Marketo consultant' })).body.id

  // The client brings in an auditor, who can look but not touch.
  const { token } = (await meera.post(`${C}/invites`, { email: 'vikram@kestrelfoods.example', role: 'auditor' })).body
  const vikram = await signedIn('vikram')
  assert.equal((await vikram.get(`${C}/board`)).status, 404)
  assert.equal((await asha.post('/invites/accept', { token })).body.error, 'other_email')
  assert.equal((await vikram.post('/invites/accept', { token })).status, 200)

  const sent = await asha.post(`${A}/handovers`, { connectionId, personId, system: 'Marketo Engage', accessLevel: 'Marketing User', reason: 'Lead scoring', risk: 'high', dueOn: tomorrow() })
  const H = `/handovers/${sent.body.id}`
  assert.equal((await vikram.post(`${C}${H}/steps`, { action: 'approve', revision: 1, note: 'ok' })).body.error, 'role')
  assert.equal((await asha.post(`${A}${H}/steps`, { action: 'approve', revision: 1, note: 'ok' })).body.error, 'wrong_side')
  await meera.signIn('meera', '/', true) // admin rights are high risk
  for (const [who, ws, action] of [[meera, C, 'approve'], [meera, C, 'grant'], [asha, A, 'return'], [meera, C, 'remove']] as const) {
    const { handover } = (await who.get(`${ws}${H}`)).body
    const done = await who.post(`${ws}${H}/steps`, { action, revision: handover.revision, note: 'CHG-1' })
    assert.equal(done.status, 200, JSON.stringify(done.body))
  }
  const file = await vikram.go(`/api${C}${H}/evidence`)
  assert.match(file.headers.get('content-disposition')!, /attachment; filename="?handover-\w{8}\.json"?/)
  const key = await (await new Browser().go('/evidence-key')).text()
  assert.deepEqual(checkEvidence(JSON.parse(await file.text()), key), [])
  const csv = await (await vikram.go(`/api${C}/register.csv`)).text()
  assert.match(csv, /"Kavya Iyer","Brightlane","Kestrel Foods","Marketo Engage"/)
})

const risky = async (b: Browser) => {
  const ws = `/workspaces/${(await b.post('/workspaces', { name: 'Kestrel Foods', sample: 'client' })).body.id}`
  const look = async () => (await b.get(`${ws}/board`)).body.handovers.find((h: any) => h.risk === 'high')
  const { id, revision } = await look()
  return { look, approve: () => b.post(`${ws}/handovers/${id}/steps`, { action: 'approve', revision, note: 'Fine' }) }
}

test('high-risk approval needs a sign-in that was asked for afresh', async () => {
  const b = await signedIn('rohan')
  const { look, approve } = await risky(b)
  assert.equal((await look()).needsStepUp, true)
  assert.equal((await approve()).body.error, 'step_up')

  const ask = new URL((await b.go('/auth/login?prompt=login')).headers.get('location')!)
  assert.deepEqual([ask.searchParams.get('prompt'), ask.searchParams.get('max_age')], ['login', '0'])
  assert.equal((await approve()).body.error, 'step_up', 'asking is not enough, the sign-in has to be finished')

  assert.equal((await b.signIn('rohan', '/w/x', true)).headers.get('location'), '/w/x')
  assert.equal((await look()).needsStepUp, false)
  const proof = b.jar.get('relay_fresh')!
  await b.signIn('rohan')
  assert.equal((await approve()).body.error, 'step_up', 'the proof belongs to one sign-in, not to the browser')
  await b.signIn('rohan', '/', true)
  const right = b.jar.get('relay_fresh')!
  for (const wrong of [proof, 'x'.repeat(right.length), '']) {
    b.jar.set('relay_fresh', wrong)
    assert.equal((await approve()).body.error, 'step_up')
  }
  b.jar.set('relay_fresh', right)
  assert.equal((await approve()).body.handover.status, 'approved')
})

test('a token that does say when the sign-in happened is believed over our own proof', async () => {
  provider.options.extraClaims = { auth_time: Math.floor(Date.now() / 1000) - 3600 }
  const b = await signedIn('rohan')
  const { look } = await risky(b)
  await b.signIn('rohan', '/', true)
  assert.equal((await look()).needsStepUp, true)
  provider.options.extraClaims = { auth_time: Math.floor(Date.now() / 1000) }
  await b.signIn('rohan')
  assert.equal((await look()).needsStepUp, false)
})

test('someone blocked in SSOJet loses access as soon as their token runs out', async () => {
  provider.options.accessTokenSeconds = 30 // inside the SDK's renewal window, so each request renews
  const b = await signedIn('rohan')
  assert.equal((await b.get('/me')).status, 200)
  assert.equal((await b.get('/me')).status, 200)
  assert.ok(provider.requests.filter((r) => r.grantType === 'refresh_token').length >= 2)
  provider.block('rohan')
  const after = await b.get('/me')
  assert.equal(after.status, 401)
  assert.equal(after.body.error, 'session_over')
})

test('an SSOJet outage is not mistaken for being signed out', async () => {
  provider.options.accessTokenSeconds = 30
  const b = await signedIn('asha')
  provider.options.tokenOutage = true
  const during = await b.get('/me')
  assert.deepEqual([during.status, during.body.error], [503, 'sign_in_unavailable'])
  provider.options.tokenOutage = false
  assert.equal((await b.get('/me')).status, 200)
})

test('only someone who runs the organisation in SSOJet can link it', async () => {
  const asha = await signedIn('asha')
  const rohan = await signedIn('rohan2')
  const link = async (b: Browser) => {
    const ws = `/workspaces/${(await b.post('/workspaces', { name: 'Brightlane' })).body.id}`
    return [ws, await b.post(`${ws}/organisation`, { link: true })] as const
  }
  assert.equal((await link(rohan))[1].body.error, 'not_organisation_admin')
  const [ws, done] = await link(asha)
  assert.equal(done.status, 200)
  assert.deepEqual((await asha.get(`${ws}/team`)).body.organisation, { name: 'Brightlane', linked: true, yours: true, canLink: true })
  assert.equal((await rohan.get('/me')).body.joined, 'Brightlane')
  assert.equal((await rohan.get(`${ws}/board`)).status, 200)
})

test('sign-in still works when the token endpoint refuses a doubled client id', async () => {
  provider.options.refuseBodyClientId = true
  const b = await signedIn('asha')
  assert.equal((await b.get('/me')).status, 200)
  assert.deepEqual(provider.requests.map((r) => r.sentBodyClientId), [true, false])
})

test('a broken or cancelled sign-in comes back to a page that says so', async () => {
  const b = new Browser()
  assert.equal((await b.go('/auth/callback?code=x&state=y')).headers.get('location'), '/?problem=sign-in')
  assert.equal((await b.go('/auth/callback?error=access_denied')).headers.get('location'), '/?problem=cancelled')
  // A callback from someone else's sign-in must not sign this browser in.
  const mine = new Browser()
  const theirs = new Browser()
  await mine.go('/auth/login')
  const authorize = new URL((await theirs.go('/auth/login')).headers.get('location')!)
  authorize.searchParams.set('persona', 'asha')
  const back = (await theirs.go(authorize.toString())).headers.get('location')!
  assert.equal((await mine.go(back)).headers.get('location'), '/?problem=sign-in')
  assert.equal((await mine.get('/me')).status, 401)
  const evil = await new Browser().signIn('asha', 'https://evil.example/')
  assert.equal(new URL(evil.headers.get('location')!, base).origin, base)
})

test('signing out ends the session, and another site cannot trigger it', async () => {
  const b = await signedIn('asha')
  assert.equal((await b.go('/auth/logout')).status, 405)
  assert.equal((await b.go('/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await b.get('/me')).status, 200)
  assert.equal((await b.go('/auth/logout', { method: 'POST', headers: { origin: base } })).status, 303)
  assert.equal((await b.get('/me')).status, 401)
})

test('requests from other sites, without a key, too big or malformed are refused', async () => {
  const b = await signedIn('asha')
  const make = (headers: Record<string, string>, body: unknown = { name: 'X' }) => b.post('/workspaces', body, headers)
  assert.equal((await make({ origin: 'https://evil.example' })).body.error, 'cross_site')
  assert.equal((await make({ 'sec-fetch-site': 'cross-site' })).body.error, 'cross_site')
  assert.equal((await make({ 'sec-fetch-site': 'same-site' })).body.error, 'cross_site')
  assert.equal((await make({ 'content-type': 'text/plain' })).status, 415)
  assert.equal((await make({ 'idempotency-key': 'short' })).status, 400)
  assert.equal((await make({}, { name: 'x'.repeat(20_000) })).status, 413)
  assert.equal((await make({}, [])).status, 400)
  assert.equal((await b.get('/workspaces/not-an-id/board')).status, 400)
  assert.equal((await new Browser().post('/workspaces', { name: 'X' })).status, 401)
  const key = { 'idempotency-key': randomUUID() }
  const one = await make(key)
  const two = await make(key)
  assert.equal(one.body.id, two.body.id)
  assert.equal(two.headers.get('idempotent-replay'), 'true')
})

test('guessing codes is slowed down', async () => {
  const b = await signedIn('meera')
  const ws = `/workspaces/${(await b.post('/workspaces', { name: 'Guess' })).body.id}`
  const statuses = []
  for (let i = 0; i < 12; i++) statuses.push((await b.post(`${ws}/companies/join`, { code: `AAAA-AAAA-${1000 + i}` })).status)
  assert.ok(statuses.includes(410) && statuses.at(-1) === 429)
})

test('pages carry strict headers, sessions are sealed, and nothing secret is logged', async () => {
  const b = await signedIn('asha')
  const page = await b.go('/w/anything/board')
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/)
  assert.equal(page.headers.get('x-powered-by'), null)
  const start = await new Browser().go('/auth/login')
  assert.match(start.headers.getSetCookie().join(), /HttpOnly/i)
  assert.match(start.headers.getSetCookie().join(), /SameSite=Lax/i)
  assert.ok(![...b.jar.values()].join().includes('asha@'))
  assert.doesNotMatch(logs.join('\n'), /Basic |refresh_token|eyJ/)
  assert.equal((await new Browser().go('/healthz')).status, 200)
  assert.equal((await new Browser().go('/nope')).status, 404)
})

test('settings that are missing or unsafe are all named, without showing a secret', () => {
  const none = readAuthConfig({})
  assert.ok(!none.ready && none.problems.length === 4)
  const bad = readAuthConfig({ SSOJET_DOMAIN: 'x/y', SSOJET_CLIENT_ID: 'id', SSOJET_CLIENT_SECRET: 'hush-hush', APP_BASE_URL: 'http://example.com/app', SSOJET_SESSION_ENCRYPTION_KEY: 'short' })
  assert.ok(!bad.ready && bad.problems.length === 4)
  assert.ok(!JSON.stringify(bad).includes('hush-hush'))
  const rotated = readAuthConfig({ SSOJET_DOMAIN: 'https://a.auth.ssojet.com/', SSOJET_CLIENT_ID: 'id', SSOJET_CLIENT_SECRET: 's', APP_BASE_URL: 'https://relay.example/', SSOJET_SESSION_ENCRYPTION_KEY: `${'n'.repeat(32)},${'o'.repeat(32)}` })
  assert.ok(rotated.ready && rotated.config.sessionSecrets.length === 2 && rotated.config.domain === 'a.auth.ssojet.com')
})

test('pages served by the host carry the same headers as pages served by the app', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8')) as { headers: { headers: { key: string; value: string }[] }[] }
  const sent = Object.fromEntries(config.headers[0]!.headers.map((h) => [h.key, h.value]))
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(sent[name], value, name)
})

test('a hosted copy can open every page address', () => {
  // The host answers workspaces and invites itself. The front page comes from the server, which has to be given the file.
  const { rewrites, functions } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { rewrites: { source: string; destination: string }[]; functions: Record<string, { includeFiles: string }> }
  assert.deepEqual(rewrites, ['/w/:path*', '/join/:token'].map((source) => ({ source, destination: '/index.html' })))
  assert.equal(functions['src/server.ts']!.includeFiles, 'public/index.html')
})

test('a server without settings says so instead of failing', async () => {
  const bare = createApp({ store: new Store(db), auth: readAuthConfig({}) }).listen(0)
  const at = `http://localhost:${(bare.address() as { port: number }).port}`
  const setup = (await (await realFetch(`${at}/api/setup`)).json()) as any
  assert.equal(setup.ready, false)
  assert.equal((await realFetch(at)).status, 200)
  assert.equal((await realFetch(`${at}/api/me`)).status, 503)
  bare.closeAllConnections()
  bare.close()
})
