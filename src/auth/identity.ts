import type { UserClaims } from '@ssojet/express'
import type { Identity } from '../db/store.js'
import { AppError } from '../domain/errors.js'

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Turns verified ID-token claims into the person the app knows. */
export function identityFrom(claims: UserClaims): Identity {
  const email = str(claims.email, 254)?.toLowerCase() ?? null
  if (!email) {
    throw new AppError(403, 'no_email', 'Your SSOJet sign-in did not include an email address, so we cannot tell who you are.')
  }
  const full = [str(claims.given_name), str(claims.family_name)].filter(Boolean).join(' ')
  const at = [claims.auth_time, claims.iat].map(Number).find((n) => Number.isFinite(n) && n > 0) ?? 0
  return {
    sub: claims.sub,
    email,
    // SSOJet may leave the claim out. Only an explicit "false" means the address is unproven.
    emailVerified: claims.email_verified !== false && claims.email_verified !== 'false',
    name: str(claims.name) ?? (full || email.split('@')[0]!),
    tenantId: str(claims.tenant_id),
    tenantName: str(claims.tenant_name),
    signedInAt: at,
  }
}
