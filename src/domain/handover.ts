import { AppError, conflict, forbidden } from './errors.js'
import type { Action, Handover, Risk, Side, Status } from './types.js'

interface Rule {
  from: readonly Status[]
  to: Status
  /** The company that may take this step. */
  by: readonly Side[]
}

/**
 * The whole lifecycle, as data. A step that is not in this table cannot happen.
 *
 *   agency: request ─┐          ┌─ return ─┐
 *   client:          └ approve ─ grant ─ (recall) ┘          └ remove → closed
 *
 * Removal is always the client's step: the client owns the system, so only the
 * client can say that the access is really gone. The client may remove access
 * without waiting for the agency to hand it back.
 */
export const RULES: Record<Exclude<Action, 'request'>, Rule> = {
  // The agency says how risky a request is, so the client has to be able to disagree.
  flag: { from: ['requested'], to: 'requested', by: ['client'] },
  approve: { from: ['requested'], to: 'approved', by: ['client'] },
  // Also after approval: until it is switched on, the client can still change its mind.
  decline: { from: ['requested', 'approved'], to: 'declined', by: ['client'] },
  withdraw: { from: ['requested', 'approved'], to: 'withdrawn', by: ['agency'] },
  grant: { from: ['approved'], to: 'active', by: ['client'] },
  extend: { from: ['active'], to: 'active', by: ['client'] },
  recall: { from: ['active'], to: 'recalled', by: ['agency', 'client'] },
  return: { from: ['active', 'recalled'], to: 'returned', by: ['agency'] },
  remove: { from: ['active', 'recalled', 'returned'], to: 'closed', by: ['client'] },
}

/** High-risk approvals need a sign-in at most this old. */
export const STEP_UP_SECONDS = 15 * 60
export const MAX_DAYS = 365

/** Access that is high risk whatever the agency ticked. */
export const soundsPowerful = (accessLevel: string) => /\b(admin\w*|owner|super ?user|full|all data|export\w*|billing|api|root)\b/i.test(accessLevel)

/** Statuses in which the person can still get into the client's system. */
export const LIVE: readonly Status[] = ['active', 'recalled', 'returned']

type Stored = Pick<Handover, 'agencyId' | 'clientId' | 'status' | 'dueOn' | 'risk' | 'revision'>

export function sideOf(h: Pick<Handover, 'agencyId' | 'clientId'>, workspaceId: string): Side {
  if (h.agencyId === workspaceId) return 'agency'
  if (h.clientId === workspaceId) return 'client'
  throw new AppError(404, 'not_found', 'This handover was not found in this workspace.')
}

/** Access that should have ended but has not been confirmed as removed. */
export function isOverdue(h: Pick<Handover, 'status' | 'dueOn'>, now: number): boolean {
  return LIVE.includes(h.status) && Date.parse(h.dueOn) <= now
}

/** A request nobody can use any more, because its end date has gone by. */
export function isLapsed(h: Pick<Handover, 'status' | 'dueOn'>, now: number): boolean {
  return (h.status === 'requested' || h.status === 'approved') && Date.parse(h.dueOn) <= now
}

/** The company whose step it is, or null when the handover is finished. */
export function holder(h: Pick<Handover, 'status' | 'dueOn'>, now: number): Side | null {
  if (isLapsed(h, now)) return 'agency'
  switch (h.status) {
    case 'requested':
    case 'approved':
    case 'returned':
      return 'client'
    case 'recalled':
      return 'agency'
    case 'active':
      return isOverdue(h, now) ? 'agency' : null
    default:
      return null
  }
}

export function allowedActions(h: Stored, side: Side, now: number): Exclude<Action, 'request'>[] {
  const actions = (Object.keys(RULES) as Exclude<Action, 'request'>[]).filter((action) => {
    const rule = RULES[action]
    if (action === 'flag' && h.risk === 'high') return false
    return rule.by.includes(side) && rule.from.includes(h.status)
  })
  return isLapsed(h, now) ? actions.filter((a) => a === 'decline' || a === 'withdraw') : actions
}

/** Checks one step and returns the status it leads to. Throws when the step is not allowed. */
export function nextStatus(input: {
  handover: Stored
  action: Exclude<Action, 'request'>
  side: Side
  revision: number
  /** True when this same person has already acted for the other company. */
  actedForOtherSide: boolean
  signedInAt: number
  now: number
}): Status {
  const { handover: h, action, side, now } = input
  const rule = RULES[action]
  if (!rule.by.includes(side)) {
    throw forbidden('wrong_side', `Only the ${rule.by[0]} can take this step.`)
  }
  if (input.revision !== h.revision) {
    throw conflict('stale', 'Someone changed this handover while you had it open. Review the latest version and try again.')
  }
  if (!rule.from.includes(h.status)) {
    throw conflict('wrong_step', `This handover is ${h.status}, so that step is not available.`)
  }
  if (isLapsed(h, now) && action !== 'decline' && action !== 'withdraw') {
    throw conflict('lapsed', 'The end date has passed, so this request cannot go ahead. The agency can send a new one.')
  }
  if (input.actedForOtherSide) {
    throw forbidden('both_sides', 'You already acted for the other company on this handover. A different person has to take this step.')
  }
  if ((action === 'approve' || action === 'extend') && needsStepUp(h.risk, input.signedInAt, now)) {
    throw forbidden('step_up', 'High-risk access needs a fresh sign-in. Confirm it is you with SSOJet, then try again.')
  }
  return rule.to
}

export function needsStepUp(risk: Risk, signedInAt: number, now: number): boolean {
  return risk === 'high' && now / 1000 - signedInAt > STEP_UP_SECONDS
}
