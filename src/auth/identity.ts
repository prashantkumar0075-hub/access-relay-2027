import type { UserClaims } from '@ssojet/express'
import type { Identity } from '../db/store.js'
import { AppError } from '../domain/errors.js'

const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/**
 * Turns verified ID-token claims into the person the app knows. `askedAfresh` says that this
 * server asked for a new sign-in, which makes the token's own date the date of that sign-in.
 */
export function identityFrom(claims: UserClaims, askedAfresh = false): Identity {
  const email = str(claims.email, 254)?.toLowerCase() ?? null
  if (!email) {
    throw new AppError(403, 'no_email', 'Your SSOJet sign-in did not include an email address, so we cannot tell who you are.')
  }
  const full = [str(claims.given_name), str(claims.family_name)].filter(Boolean).join(' ')
  const at = Number(claims.auth_time ?? (askedAfresh ? claims.iat : undefined))
  return {
    sub: claims.sub,
    email,
    // Some company sign-ins carry no such claim. Only an explicit "false" is refused, since an invite also needs its secret link.
    emailVerified: claims.email_verified !== false && claims.email_verified !== 'false',
    name: str(claims.name) ?? (full || email.split('@')[0]!),
    tenantId: str(claims.tenant_id),
    tenantName: str(claims.tenant_name),
    // When nobody can say how old the sign-in is, it counts as old.
    signedInAt: Number.isFinite(at) ? at : 0,
  }
}
