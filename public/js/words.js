/** Every phrase that depends on a handover's state, in one place. */

export const ACTION = {
  request: { done: 'asked for access' },
  flag: { button: 'Mark as high risk', done: 'marked the access as high risk', note: 'Why is it high risk?', kind: 'plain', said: 'Marked as high risk' },
  approve: { button: 'Approve', done: 'approved', note: 'Why is this fine?', kind: 'primary', said: 'Approved' },
  decline: { button: 'Decline', done: 'declined', note: 'Why not?', kind: 'plain', said: 'Declined' },
  withdraw: { button: 'Withdraw request', done: 'withdrew the request', note: 'Why is it not needed?', kind: 'plain', said: 'Request withdrawn' },
  grant: { button: 'Mark as switched on', done: 'switched the access on', note: 'Ticket number or a short note', kind: 'primary', said: 'Marked as switched on' },
  extend: { button: 'Give more time', done: 'gave more time', note: 'Why is more time needed?', kind: 'primary', said: 'End date moved' },
  recall: { button: 'Recall access', done: 'recalled the access', note: 'Why does it have to end now?', kind: 'danger', said: 'Recalled' },
  return: { button: 'Hand back', done: 'handed the access back', note: 'What was finished, and logged out of?', kind: 'primary', said: 'Handed back' },
  remove: { button: 'Confirm removal', done: 'confirmed the access is removed', note: 'Ticket number or a short note', kind: 'primary', said: 'Removal confirmed' },
}

export const ROLE = {
  owner: 'Owner, can do everything',
  operator: 'Operator, can work on handovers',
  auditor: 'Auditor, can only look',
}

/** One sentence on where things stand, from the reader's side. */
export function standing(h) {
  const mine = h.holder === h.side
  if (h.lapsed) return mine ? 'The end date passed before it started. Withdraw it, or send a new one.' : `The end date passed before it started. ${h.partner} can send a new one.`
  switch (h.status) {
    case 'requested': return mine ? 'Decide if they should get in.' : `${h.partner} is deciding.`
    case 'approved': return mine ? `Switch it on in ${h.system}, then say so here.` : `${h.partner} is switching it on.`
    case 'active':
      if (h.overdue) return mine ? 'This should have ended. Hand it back.' : `This should have ended. Recall it, remove it in ${h.system}, or give more time.`
      return 'In use.'
    case 'recalled': return mine ? 'Recalled. Log out, then hand it back.' : `Recalled. ${h.partner} has to hand it back, or you can remove it now.`
    case 'returned': return mine ? `Remove it in ${h.system}, then confirm here.` : `Handed back. ${h.partner} has to confirm the removal.`
    case 'closed': return 'Gone, and confirmed.'
    case 'declined': return 'Declined.'
    case 'withdrawn': return 'Withdrawn.'
    default: return h.status
  }
}

export const isLive = (h) => ['active', 'recalled', 'returned'].includes(h.status)
export const isOver = (h) => ['closed', 'declined', 'withdrawn'].includes(h.status)
