import { randomBytes } from 'node:crypto'

export interface AuthConfig {
  domain: string
  clientId: string
  clientSecret: string
  appBaseUrl: string
  /** The first key seals new sessions. The others still open old ones, so keys can be rotated. Empty: the server keeps its own. */
  sessionSecrets: string[]
}

export type AuthSetup = { ready: true; config: AuthConfig } | { ready: false; problems: string[] }

/** Reads the SSOJet settings and explains every problem at once, never echoing a secret. */
export function readAuthConfig(env: NodeJS.ProcessEnv): AuthSetup {
  const problems: string[] = []
  const need = (name: string) => {
    const value = env[name]?.trim() ?? ''
    if (!value) problems.push(`${name} is not set.`)
    return value
  }
  const domain = need('SSOJET_DOMAIN').replace(/^https:\/\//, '').replace(/\/+$/, '')
  const clientId = need('SSOJET_CLIENT_ID')
  const clientSecret = need('SSOJET_CLIENT_SECRET')
  const appBaseUrl = need('APP_BASE_URL').replace(/\/+$/, '')
  const sessionSecrets = (env.SSOJET_SESSION_ENCRYPTION_KEY ?? '').split(',').map((k) => k.trim()).filter(Boolean)

  if (domain && !/^[a-z0-9.-]+\.[a-z]+$/i.test(domain)) problems.push('SSOJET_DOMAIN must be a host name, such as your-project.auth.ssojet.com.')
  if (appBaseUrl) {
    try {
      const url = new URL(appBaseUrl)
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) problems.push('APP_BASE_URL must start with https:// unless it is localhost.')
      if (url.origin !== appBaseUrl) problems.push('APP_BASE_URL must be an address with no path after it.')
    } catch {
      problems.push('APP_BASE_URL is not a valid address.')
    }
  }
  if (sessionSecrets.some((k) => k.length < 32)) {
    problems.push('Each SSOJET_SESSION_ENCRYPTION_KEY needs at least 32 characters. `npm run new-key` prints one.')
  }
  return problems.length ? { ready: false, problems } : { ready: true, config: { domain, clientId, clientSecret, appBaseUrl, sessionSecrets } }
}

export const newSessionKey = () => randomBytes(32).toString('base64')
