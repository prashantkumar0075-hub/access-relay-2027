import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AppError } from '../src/domain/errors.js'
import { allowedActions, holder, isLapsed, isOverdue, nextStatus, RULES, soundsPowerful } from '../src/domain/handover.js'
import * as input from '../src/domain/input.js'
import { checkEvidence, firstBreak, issueEvidence, newSigningKey, seal } from '../src/domain/ledger.js'
import type { Handover, LedgerEvent, Side, Status } from '../src/domain/types.js'
import { csvCell } from '../src/http/csv.js'

const NOW = Date.parse('2027-01-10T10:00:00Z')
const DAY = 86_400_000
const handover = (change: Partial<Handover> = {}): Handover => ({
  id: 'h1', connectionId: 'k', agencyId: 'A', clientId: 'C', agencyName: 'Brightlane', clientName: 'Kestrel Foods', personId: 'p', personName: 'Kavya Iyer',
  system: 'Salesforce', accessLevel: 'Read', reason: 'Audit', risk: 'standard', dueOn: new Date(NOW + DAY).toISOString(), status: 'requested', revision: 1,
  grantRef: null, removalRef: null, createdAt: new Date(NOW).toISOString(), ...change,
})
const step = (h: Handover, action: keyof typeof RULES, side: Side, extra = {}) =>
  nextStatus({ handover: h, action, side, revision: h.revision, actedForOtherSide: false, signedInAt: NOW / 1000, now: NOW, ...extra })
const code = (expected: string) => (e: unknown) => e instanceof AppError && e.code === expected

test('every step works only for the right company and only from the right status', () => {
  const statuses: Status[] = ['requested', 'approved', 'active', 'recalled', 'returned', 'closed', 'declined', 'withdrawn']
  for (const status of statuses) {
    for (const side of ['agency', 'client'] as const) {
      for (const action of Object.keys(RULES) as (keyof typeof RULES)[]) {
        const rule = RULES[action]
        const h = handover({ status })
        if (rule.by.includes(side) && rule.from.includes(status)) assert.equal(step(h, action, side), rule.to)
        else assert.throws(() => step(h, action, side), AppError, `${side} ${action} from ${status}`)
      }
    }
  }
})

test('only the client can say that access is gone', () => {
  for (const status of ['active', 'recalled', 'returned'] as const) {
    assert.throws(() => step(handover({ status }), 'remove', 'agency'), code('wrong_side'))
    assert.equal(step(handover({ status }), 'remove', 'client'), 'closed')
  }
})

test('access past its end date can still be closed, which is when it matters most', () => {
  const late = handover({ status: 'active', dueOn: new Date(NOW - DAY).toISOString() })
  assert.equal(isOverdue(late, NOW), true)
  assert.equal(holder(late, NOW), 'agency')
  assert.equal(step(late, 'return', 'agency'), 'returned')
  assert.equal(step(late, 'remove', 'client'), 'closed')
})

test('a request past its end date can only be stopped', () => {
  for (const status of ['requested', 'approved'] as const) {
    const late = handover({ status, dueOn: new Date(NOW).toISOString() })
    assert.equal(isLapsed(late, NOW), true)
    assert.throws(() => step(late, status === 'requested' ? 'approve' : 'grant', 'client'), code('lapsed'))
    assert.equal(step(late, 'withdraw', 'agency'), 'withdrawn')
    assert.ok(allowedActions(late, 'client', NOW).every((a) => a === 'decline'))
  }
})

test('stale versions, acting for both sides and old sign-ins are refused', () => {
  assert.throws(() => step(handover(), 'approve', 'client', { revision: 9 }), code('stale'))
  assert.throws(() => step(handover(), 'approve', 'client', { actedForOtherSide: true }), code('both_sides'))
  const risky = handover({ risk: 'high' })
  assert.throws(() => step(risky, 'approve', 'client', { signedInAt: NOW / 1000 - 901 }), code('step_up'))
  assert.equal(step(risky, 'approve', 'client', { signedInAt: NOW / 1000 - 899 }), 'approved')
  assert.equal(step(risky, 'decline', 'client', { signedInAt: 0 }), 'declined')
  assert.throws(() => step({ ...risky, status: 'active' }, 'extend', 'client', { signedInAt: 0 }), code('step_up'))
  for (const level of ['System Administrator', 'Full export', 'Billing contact', 'Account owner']) assert.ok(soundsPowerful(level), level)
  for (const level of ['Read-only report access', 'Content Builder editor']) assert.ok(!soundsPowerful(level), level)
})

const chain = (): LedgerEvent[] => {
  const at = new Date(NOW).toISOString()
  const one = seal('h1', null, { at, side: 'agency', company: 'Brightlane', actor: 'Asha', actorEmail: 'asha@brightlane.example', action: 'request', note: 'Audit' })
  const two = seal('h1', one, { at, side: 'client', company: 'Kestrel Foods', actor: 'Meera', actorEmail: 'meera@kestrel.example', action: 'approve', note: 'Fine' })
  return [one, two]
}

test('the record shows any edit, removal, swap or move to another handover', () => {
  const events = chain()
  assert.equal(firstBreak('h1', events), null)
  assert.equal(firstBreak('h1', [events[0]!, { ...events[1]!, note: 'Not fine' }]), 2)
  assert.equal(firstBreak('h1', [events[1]!]), 1)
  assert.equal(firstBreak('h1', [events[1]!, events[0]!]), 1)
  assert.equal(firstBreak('h2', events), 1)
})

test('an evidence file fails when its facts, records, length or signer change', () => {
  const key = newSigningKey()
  const issue = (privatePem: string) => issueEvidence({ handover: handover({ status: 'approved', revision: 2 }), events: chain(), sample: false, privatePem, now: NOW })
  const pack = issue(key)
  assert.deepEqual(checkEvidence(pack, pack.publicKey), [])
  const round = JSON.parse(JSON.stringify(pack)) as typeof pack
  assert.deepEqual(checkEvidence(round), [])
  assert.ok(checkEvidence({ ...pack, handover: { ...pack.handover, accessLevel: 'Admin' } }).length)
  assert.ok(checkEvidence({ ...pack, issuedAt: new Date(NOW + 1).toISOString() }).length)
  assert.ok(checkEvidence({ ...pack, events: pack.events.slice(0, 1) }).length)
  for (const extra of [{ approvedBy: 'CEO' }, { sample: true }, { events: [{ ...pack.events[0]!, boss: 'yes' }, pack.events[1]!] }]) {
    assert.ok(checkEvidence({ ...pack, ...extra } as typeof pack).length, JSON.stringify(Object.keys(extra)))
  }
  const forged = issue(newSigningKey())
  assert.deepEqual(checkEvidence(forged), [])
  assert.equal(checkEvidence(forged, pack.publicKey).length, 1)
})

test('input keeps out pasted passwords, hidden characters, past dates and long stays', () => {
  const ok = (v: unknown) => input.note({ v }, 'v', 'Note')
  assert.equal(ok('  CHG-12 switched on '), 'CHG-12 switched on')
  assert.equal(ok('Reset the password policy page'), 'Reset the password policy page')
  for (const bad of ['', '   ', 5, null, 'x'.repeat(241), 'password: hunter2', 'API key = abc123', 'safe\u202Egnp']) assert.throws(() => ok(bad), AppError)
  const end = (v: string) => input.endDate({ v }, 'v', NOW)
  assert.throws(() => end('2027-01-10T09:59:59Z'), AppError)
  assert.throws(() => end('2028-02-01T00:00:00Z'), AppError)
  assert.throws(() => end('soon'), AppError)
  assert.equal(end('2027-02-01T18:29:59Z'), '2027-02-01T18:29:59.000Z')
})

test('a spreadsheet never runs what somebody typed', () => {
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`)
  for (const start of ['+', '-', '@', '\t=', ' =']) assert.ok(csvCell(`${start}1`).startsWith(`"'`))
  assert.equal(csvCell('Plain, text'), '"Plain, text"')
})
