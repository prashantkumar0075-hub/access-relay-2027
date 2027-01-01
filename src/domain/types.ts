export type Role = 'owner' | 'operator' | 'auditor'
export const ROLES: readonly Role[] = ['owner', 'operator', 'auditor']

/** Which company is acting. Every handover has exactly one of each. */
export type Side = 'agency' | 'client'

export type Status =
  | 'requested'
  | 'approved'
  | 'active'
  | 'recalled'
  | 'returned'
  | 'closed'
  | 'declined'
  | 'withdrawn'

export type Risk = 'standard' | 'high'

export type Action =
  | 'request'
  | 'flag'
  | 'approve'
  | 'decline'
  | 'withdraw'
  | 'grant'
  | 'extend'
  | 'recall'
  | 'return'
  | 'remove'

export const SYSTEMS = [
  'Salesforce',
  'Marketo Engage',
  'Marketing Cloud',
  'HubSpot',
  'Google Ads',
  'Google Analytics',
  'WordPress',
  'Other system',
] as const

export interface Handover {
  id: string
  connectionId: string
  agencyId: string
  clientId: string
  agencyName: string
  clientName: string
  personId: string
  personName: string
  system: string
  accessLevel: string
  reason: string
  risk: Risk
  dueOn: string
  status: Status
  revision: number
  grantRef: string | null
  removalRef: string | null
  createdAt: string
}

export interface LedgerEvent {
  seq: number
  at: string
  side: Side
  company: string
  actor: string
  actorEmail: string
  action: Action
  note: string
  prev: string
  digest: string
}

/** A signed-in person acting inside one workspace they belong to. */
export interface Actor {
  userId: string
  name: string
  email: string
  workspaceId: string
  workspaceName: string
  role: Role
  /** Epoch seconds of the SSOJet sign-in behind this session. */
  signedInAt: number
}
