import { SSOJetManagement } from '@ssojet/server-js'

/** Says whether a person runs an SSOJet organisation. */
export type OrganisationAdminCheck = (tenantId: string, sub: string) => Promise<boolean>

/**
 * Asks SSOJet's Management API, never the token: a claim is a snapshot from sign-in,
 * and a token says only which organisation someone belongs to, not that they run it.
 * Returns null when no management credentials are set, and linking is then switched off.
 */
export function organisationAdminCheck(env: NodeJS.ProcessEnv): OrganisationAdminCheck | null {
  const clientId = env.SSOJET_MANAGEMENT_CLIENT_ID?.trim()
  const clientSecret = env.SSOJET_MANAGEMENT_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) return null
  const management = new SSOJetManagement({ clientId, clientSecret, scope: 'read' })
  return (tenantId, sub) => management.isTenantAdmin(tenantId, sub)
}
