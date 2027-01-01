import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'

/**
 * A tiny OpenID Connect provider for practice and tests. It is NOT SSOJet, and the
 * app never uses it unless you start `npm run demo`. It exists so the real SSOJet SDK
 * can go through its real steps (discovery, PKCE, code exchange, signature check,
 * refresh) without an account or a network.
 */
export const PRACTICE_DOMAIN = 'practice.auth.ssojet.test'

export interface Persona {
  id: string
  name: string
  email: string
  about: string
  claims?: Record<string, unknown>
}

const BRIGHTLANE = { tenant_id: 'practice-brightlane', tenant_name: 'Brightlane' }
const KESTREL = { tenant_id: 'practice-kestrel', tenant_name: 'Kestrel Foods' }

/** Stands in for SSOJet's Management API: Asha and Meera run their organisations. */
export const practiceAdmin = async (tenantId: string, sub: string) =>
  PERSONAS.some((p) => ['asha', 'meera'].includes(p.id) && sub === `practice|${p.id}` && p.claims?.tenant_id === tenantId)

export const PERSONAS: Persona[] = [
  { id: 'asha', name: 'Asha Nair', email: 'asha@brightlane.example', about: 'Delivery head at the agency, Brightlane', claims: BRIGHTLANE },
  { id: 'rohan', name: 'Rohan Mehta', email: 'rohan@brightlane.example', about: 'Project lead at the agency, Brightlane', claims: BRIGHTLANE },
  { id: 'meera', name: 'Meera Kapoor', email: 'meera@kestrelfoods.example', about: 'Salesforce owner at the client, Kestrel Foods', claims: KESTREL },
  { id: 'vikram', name: 'Vikram Shah', email: 'vikram@kestrelfoods.example', about: 'Internal auditor at the client, Kestrel Foods', claims: KESTREL },
]

interface Grant { persona: Persona; nonce: string; challenge: string; redirectUri: string; authTime: number }

export interface PracticeProvider {
  /** Sends requests for the practice domain here, and everything else to `fallback`. */
  fetch(fallback: typeof fetch): typeof fetch
  /** Renewal stops working for this person, as when an admin blocks them. */
  block(personaId: string): void
  close(): Promise<void>
  /** Test switches. */
  options: { refuseBodyClientId: boolean; tokenOutage: boolean; accessTokenSeconds: number; extraClaims: Record<string, unknown> }
  requests: { grantType: string; sentBodyClientId: boolean }[]
}

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url')
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export async function startPracticeProvider(
  client: { id: string; secret: string; redirectUri: string },
  port = 0,
  personas: Persona[] = PERSONAS,
): Promise<PracticeProvider> {
  const issuer = `https://${PRACTICE_DOMAIN}/`
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const kid = randomUUID()
  const grants = new Map<string, Grant>()
  const refresh = new Map<string, Persona>()
  const blocked = new Set<string>()
  const options = { refuseBodyClientId: false, tokenOutage: false, accessTokenSeconds: 3600, extraClaims: {} as Record<string, unknown> }
  const requests: PracticeProvider['requests'] = []

  function idToken(g: Grant): string {
    const now = Math.floor(Date.now() / 1000)
    const body = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }))}.${b64(
      JSON.stringify({
        iss: issuer, aud: client.id, sub: `practice|${g.persona.id}`, iat: now, exp: now + 3600, auth_time: g.authTime, nonce: g.nonce,
        email: g.persona.email, email_verified: true, name: g.persona.name, ...g.persona.claims, ...options.extraClaims,
      }),
    )}`
    return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`
  }

  function token(body: URLSearchParams, authorization: string | undefined): [number, unknown] {
    if (options.tokenOutage) return [503, { error: 'temporarily_unavailable' }]
    requests.push({ grantType: body.get('grant_type') ?? '', sentBodyClientId: body.has('client_id') })
    if (authorization !== `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`) return [401, { error: 'invalid_client' }]
    if (options.refuseBodyClientId && body.has('client_id')) return [401, { error: 'invalid_client' }]
    const answer = (persona: Persona, extra: object) => {
      const next = randomBytes(24).toString('base64url')
      refresh.set(next, persona)
      return [200, { access_token: randomBytes(24).toString('base64url'), token_type: 'Bearer', expires_in: options.accessTokenSeconds, refresh_token: next, ...extra }] as [number, unknown]
    }
    if (body.get('grant_type') === 'refresh_token') {
      const persona = refresh.get(body.get('refresh_token') ?? '')
      refresh.delete(body.get('refresh_token') ?? '')
      return !persona || blocked.has(persona.id) ? [400, { error: 'invalid_grant' }] : answer(persona, {})
    }
    const g = grants.get(body.get('code') ?? '')
    grants.delete(body.get('code') ?? '')
    const proof = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url')
    if (!g || g.challenge !== proof || g.redirectUri !== body.get('redirect_uri')) return [400, { error: 'invalid_grant' }]
    return answer(g.persona, { id_token: idToken(g) })
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost`)
    const json = (status: number, value: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer, authorization_endpoint: `${local()}/authorize`, token_endpoint: `${issuer}oauth2/token`, jwks_uri: `${issuer}jwks.json`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (url.pathname === '/jwks.json') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] })
    if (url.pathname === '/oauth2/token' && req.method === 'POST') {
      let text = ''
      req.on('data', (c) => (text += c)).on('end', () => json(...token(new URLSearchParams(text), req.headers.authorization)))
      return
    }
    if (url.pathname === '/authorize') {
      const q = url.searchParams
      if (q.get('client_id') !== client.id || q.get('redirect_uri') !== client.redirectUri) return json(400, { error: 'invalid_request' })
      const back = new URL(client.redirectUri)
      back.searchParams.set('state', q.get('state') ?? '')
      const persona = personas.find((p) => p.id === q.get('persona'))
      if (!persona) {
        const hint = q.get('login_hint')
        const shown = personas.filter((p) => !hint || p.email === hint)
        return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(url, shown.length ? shown : personas))
      }
      const code = randomBytes(24).toString('base64url')
      grants.set(code, { persona, nonce: q.get('nonce') ?? '', challenge: q.get('code_challenge') ?? '', redirectUri: client.redirectUri, authTime: Math.floor(Date.now() / 1000) })
      back.searchParams.set('code', code)
      return void res.writeHead(302, { location: back.toString() }).end()
    }
    json(404, { error: 'not_found' })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const local = () => `http://localhost:${(server.address() as { port: number }).port}`

  return {
    options,
    requests,
    block: (id) => void blocked.add(id),
    fetch: (fallback) => (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.host !== PRACTICE_DOMAIN) return fallback(input, init)
      return fallback(`http://127.0.0.1:${(server.address() as { port: number }).port}${url.pathname}${url.search}`, init)
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()))
        server.closeAllConnections()
      }),
  }
}

function page(url: URL, personas: Persona[]): string {
  const rows = personas
    .map((p) => {
      const to = new URLSearchParams(url.searchParams)
      to.set('persona', p.id)
      return `<li><a href="/authorize?${escape(to.toString())}"><b>${escape(p.name)}</b><br>${escape(p.about)}</a></li>`
    })
    .join('')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Practice sign-in</title>
<style>body{font:17px/1.5 system-ui;max-width:28rem;margin:3rem auto;padding:0 1rem;color:#1b2440}ul{list-style:none;padding:0}a{display:block;padding:.8rem 1rem;margin:.5rem 0;border:1px solid #9aa6bd;border-radius:6px;color:inherit;text-decoration:none}a:hover,a:focus{background:#eef2f7}</style>
<h1>Practice sign-in</h1><p>This page stands in for SSOJet on your own computer. Pick who you want to be.</p><ul>${rows}</ul></html>`
}
