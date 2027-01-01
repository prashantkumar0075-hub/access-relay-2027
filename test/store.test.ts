import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { newSessionKey } from '../src/auth/config.js'
import type { Database } from '../src/db/database.js'
import { Store } from '../src/db/store.js'
import { AppError } from '../src/domain/errors.js'
import { checkEvidence, firstBreak } from '../src/domain/ledger.js'
import { ask, connect, identity, member, openDatabase, twoCompanies } from './helpers.js'

let db: Database
let store: Store
before(async () => void (store = new Store((db = await openDatabase()))))
after(() => db.close())
const code = (expected: string) => (e: unknown) => e instanceof AppError && e.code === expected

test('a full handover, from the request to the confirmed removal', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const id = await ask(store, agency, connectionId, personId)
  await store.act(client, id, 'approve', 1, 'Fine')
  await store.act(client, id, 'grant', 2, 'CHG-1')
  await store.act(agency, id, 'return', 3, 'Work finished')
  const { handover, events } = await store.act(client, id, 'remove', 4, 'CHG-2')
  assert.equal(handover.status, 'closed')
  assert.equal(handover.grantRef, 'CHG-1')
  assert.equal(handover.removalRef, 'CHG-2')
  assert.deepEqual(events.map((e) => [e.side, e.action]), [['agency', 'request'], ['client', 'approve'], ['client', 'grant'], ['agency', 'return'], ['client', 'remove']])
  assert.equal(firstBreak(id, events), null)
  assert.deepEqual(checkEvidence(await store.evidence(agency, id)), [])
})

test('another company sees nothing and can change nothing, even with the right ids', async () => {
  const one = await twoCompanies(store)
  const two = await twoCompanies(store)
  const id = await ask(store, one.agency, one.connectionId, one.personId)
  for (const stranger of [two.agency, two.client]) {
    await assert.rejects(store.handover(stranger, id), code('not_found'))
    await assert.rejects(store.evidence(stranger, id), code('not_found'))
    await assert.rejects(store.act(stranger, id, 'approve', 1, 'Mine now'), code('not_found'))
    assert.ok((await store.board(stranger)).handovers.every((h) => h.id !== id))
  }
  await assert.rejects(ask(store, two.agency, one.connectionId, two.personId), code('not_found'))
  await assert.rejects(ask(store, two.agency, two.connectionId, one.personId), code('not_found'))
  await assert.rejects(store.personLeft(two.agency, one.personId), code('not_found'))
  await assert.rejects(store.endConnection(two.agency, one.connectionId), code('not_found'))
  await assert.rejects(store.actor(two.agency.userId, one.agency.workspaceId, 0), code('not_found'))
})

test('the database itself keeps companies apart, also when a query forgets to', async () => {
  const one = await twoCompanies(store)
  const two = await twoCompanies(store)
  const id = await ask(store, one.agency, one.connectionId, one.personId)
  await db.transaction({ workspaceId: two.client.workspaceId }, async (q) => {
    for (const table of ['handover', 'handover_event', 'person', 'connection', 'invite', 'membership', 'workspace', 'app_user']) {
      const rows = await q(`SELECT * FROM ${table}`)
      assert.ok(!JSON.stringify(rows).includes(one.agency.workspaceId), `${table} leaks`)
      assert.ok(!JSON.stringify(rows).includes(id), `${table} leaks`)
    }
    assert.deepEqual(await q(`UPDATE handover SET status = 'closed' WHERE id = $1 RETURNING id`, [id]), [])
  })
  // The client can read the partner's name and the handover, but not the partner's staff list.
  await db.transaction({ workspaceId: one.client.workspaceId }, async (q) => {
    assert.equal((await q('SELECT id FROM handover')).length, 1)
    assert.equal((await q('SELECT id FROM person')).length, 0)
  })
  for (const sql of ['SELECT * FROM server_key', 'SELECT * FROM idempotency', `INSERT INTO workspace (name) VALUES ('x')`, `DELETE FROM handover_event`, `UPDATE handover_event SET note = 'x'`, `INSERT INTO membership SELECT workspace_id, user_id, 'owner' FROM membership`]) {
    await assert.rejects(db.transaction({ workspaceId: one.client.workspaceId }, (q) => q(sql)), /permission denied/, sql)
  }
})

test('the record cannot be rewritten, not even by the server itself', async () => {
  const { agency, connectionId, personId } = await twoCompanies(store)
  const id = await ask(store, agency, connectionId, personId)
  for (const sql of [`UPDATE handover_event SET note = 'edited'`, `UPDATE handover_event SET actor_user_id = NULL, actor = 'Someone else'`, `DELETE FROM handover_event`]) {
    await assert.rejects(db.transaction('system', (q) => q(`${sql} WHERE handover_id = $1`, [id])), /append-only/, sql)
  }
  await assert.rejects(db.transaction('system', (q) => q('TRUNCATE handover_event')), /append-only/)
})

test('one leaver is recalled at every client in one step', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const second = await twoCompanies(store)
  const other = await connect(store, agency, second.client)
  const live = await ask(store, agency, connectionId, personId)
  await store.act(client, live, 'approve', 1, 'ok')
  await store.act(client, live, 'grant', 2, 'CHG-1')
  const liveToo = await ask(store, agency, other, personId)
  await store.act(second.client, liveToo, 'approve', 1, 'ok')
  await store.act(second.client, liveToo, 'grant', 2, 'CHG-1')
  const pending = await ask(store, agency, other, personId, { system: 'HubSpot' })
  const { id: colleague } = await store.addPerson(agency, 'Daniel Brooks', 'Developer')
  const untouched = await ask(store, agency, connectionId, colleague)

  assert.deepEqual(await store.personLeft(agency, personId), { recalled: 2, stopped: 1 })
  assert.equal((await store.handover(client, live)).handover.status, 'recalled')
  assert.equal((await store.handover(second.client, liveToo)).handover.status, 'recalled')
  assert.equal((await store.handover(second.client, pending)).handover.status, 'withdrawn')
  assert.equal((await store.handover(client, untouched)).handover.status, 'requested')
  await assert.rejects(ask(store, agency, connectionId, personId), code('person_left'))
  await assert.rejects(store.personLeft(agency, personId), code('not_found'))
  // The client does not have to wait for the agency to remove a recalled login.
  const removed = (await store.act(client, live, 'remove', 4, 'CHG-9')).handover
  assert.deepEqual([removed.status, removed.handedBack], ['closed', false])
})

test('ending the work recalls what is live, stops what is open and blocks new requests', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const live = await ask(store, agency, connectionId, personId)
  await store.act(client, live, 'approve', 1, 'ok')
  await store.act(client, live, 'grant', 2, 'CHG-1')
  await ask(store, agency, connectionId, personId)
  assert.deepEqual(await store.endConnection(client, connectionId), { recalled: 1, stopped: 1 })
  await assert.rejects(ask(store, agency, connectionId, personId), code('not_found'))
  assert.equal((await store.act(agency, live, 'return', 4, 'Logged out')).handover.status, 'returned')
})

test('an approved request cannot be switched on after the work has ended', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const id = await ask(store, agency, connectionId, personId)
  await store.act(client, id, 'approve', 1, 'ok')
  await store.endConnection(client, connectionId)
  const { handover } = await store.handover(client, id)
  assert.ok(!handover.actions.includes('grant'), `status is ${handover.status}`)
})

test('of two people pressing at the same moment, one wins and one is told', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const colleague = await member(store, client, `Vikram${Date.now()}`, 'operator')
  const id = await ask(store, agency, connectionId, personId)
  const results = await Promise.allSettled([store.act(client, id, 'approve', 1, 'yes'), store.act(colleague, id, 'decline', 1, 'no'), store.act(agency, id, 'withdraw', 1, 'not needed')])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const r of results) if (r.status === 'rejected') assert.ok(code('stale')(r.reason))
  assert.equal((await store.handover(client, id)).events.length, 2)
})

test('the same request sent twice acts once', async () => {
  const { agency, connectionId, personId } = await twoCompanies(store)
  const send = () => store.once(agency.userId, 'key-1234567890abcdef', 'same', () => ask(store, agency, connectionId, personId))
  const sent = await Promise.allSettled([send(), send()])
  assert.ok(sent.some((r) => r.status === 'fulfilled'))
  const again = await send()
  assert.equal(again.repeated, true)
  assert.equal((await store.board(agency)).handovers.length, 1)
  await assert.rejects(store.once(agency.userId, 'key-1234567890abcdef', 'different', async () => 1), code('key_reused'))
  await assert.rejects(store.once(agency.userId, 'key-that-fails-1234', 'x', async () => { throw new Error('down') }), /down/)
  assert.deepEqual(await store.once(agency.userId, 'key-that-fails-1234', 'x', async () => 7), { result: 7, repeated: false })
})

test('one person in both companies cannot run a handover alone', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const who = identity(`Both${Date.now()}`)
  const { user } = await store.signIn(who)
  for (const owner of [agency, client]) await store.acceptInvite(user.id, who, (await store.invite(owner, who.email, 'operator')).token)
  const asAgency = await store.actor(user.id, agency.workspaceId, Date.now() / 1000)
  const asClient = await store.actor(user.id, client.workspaceId, Date.now() / 1000)
  const id = await ask(store, asAgency, connectionId, personId)
  await assert.rejects(store.act(asClient, id, 'approve', 1, 'me again'), code('both_sides'))
  assert.equal((await store.act(client, id, 'approve', 1, 'ok')).handover.status, 'approved')
})

test('invites need the link and the right, proven address, and work once', async () => {
  const { agency } = await twoCompanies(store)
  const who = identity(`New${Date.now()}`)
  const { user } = await store.signIn(who)
  const { token } = await store.invite(agency, who.email, 'auditor')
  await assert.rejects(store.acceptInvite(user.id, { email: 'else@example.com', emailVerified: true }, token), code('other_email'))
  await assert.rejects(store.acceptInvite(user.id, { email: who.email, emailVerified: false }, token), code('other_email'))
  await assert.rejects(store.acceptInvite(user.id, who, 'wrong'), code('invite_over'))
  await store.acceptInvite(user.id, who, token)
  await assert.rejects(store.acceptInvite(user.id, who, token), code('invite_over'))
  const auditor = await store.actor(user.id, agency.workspaceId, 0)
  await assert.rejects(async () => store.addPerson(auditor, 'x', 'y'), code('role'))
  await assert.rejects(async () => store.invite(auditor, 'a@b.co', 'owner'), code('role'))
  assert.equal(JSON.stringify(await store.team(auditor)).includes(token), false)
})

test('a workspace always keeps one owner', async () => {
  const { agency } = await twoCompanies(store)
  await assert.rejects(store.changeRole(agency, agency.userId, 'auditor'), code('last_owner'))
  await assert.rejects(store.changeRole(agency, agency.userId, null), code('last_owner'))
  const second = await member(store, agency, `Rohan${Date.now()}`, 'owner')
  await store.changeRole(agency, second.userId, null)
  await assert.rejects(store.actor(second.userId, agency.workspaceId, 0), code('not_found'))
})

test('connection codes work once, not for your own company, and not when expired', async () => {
  const { agency, client } = await twoCompanies(store)
  const third = (await twoCompanies(store)).client
  const { code: text } = await store.newConnectionCode(agency)
  await assert.rejects(store.redeemCode(agency, text), code('bad_input'))
  await assert.rejects(store.redeemCode(client, text), code('already_connected'))
  await store.redeemCode(third, ` ${text.toLowerCase().replaceAll('-', ' ')} `)
  await assert.rejects(store.redeemCode(third, text), code('code_over'))
  const { code: unused } = await store.newConnectionCode(agency)
  await store.endConnection(agency, (await store.companies(agency)).find((c) => c.pending)!.id)
  await assert.rejects(store.redeemCode((await twoCompanies(store)).client, unused), code('code_over'))
  const later = new Store(db, () => Date.now() + 8 * 86_400_000)
  await assert.rejects(later.redeemCode((await twoCompanies(store)).client, (await store.newConnectionCode(agency)).code), code('code_over'))
})

test('people who come in through a company’s SSOJet organisation join it as auditors', async () => {
  const tenantId = `tenant-${Date.now()}`
  const { user } = await store.signIn(identity(`Owner${Date.now()}`, { tenantId }))
  const { id } = await store.createWorkspace(user.id, 'Kestrel Foods', null)
  const owner = await store.actor(user.id, id, 0)
  const who = identity(`Colleague${Date.now()}`, { tenantId })
  assert.equal((await store.signIn(who)).joined, null, 'nobody joins before the link is made')
  await store.linkOrganisation(owner, tenantId)
  const colleague = await store.signIn(who)
  assert.equal(colleague.joined, 'Kestrel Foods')
  assert.deepEqual(colleague.workspaces.map((w) => [w.id, w.role]), [[id, 'auditor']])
  assert.equal((await store.signIn(identity(`Stranger${Date.now()}`, { tenantId: 'other' }))).workspaces.length, 0)

  // An invite lifts an auditor who came in by themselves, and never lowers anyone.
  const db2 = colleague.user.id
  await store.changeRole(owner, db2, null)
  assert.equal((await store.signIn(who)).workspaces.length, 0, 'a removed person does not come back on their own')
  await store.acceptInvite(db2, who, (await store.invite(owner, who.email, 'auditor')).token)
  assert.deepEqual((await store.signIn(who)).workspaces.map((w) => w.role), ['auditor'])
  const late = identity(`Late${Date.now()}`, { tenantId })
  const { token } = await store.invite(owner, late.email, 'operator')
  const { user: lateUser } = await store.signIn(late)
  await store.acceptInvite(lateUser.id, late, token)
  assert.deepEqual((await store.signIn(late)).workspaces.map((w) => w.role), ['operator'])

  const rival = await twoCompanies(store)
  await assert.rejects(store.linkOrganisation(rival.agency, tenantId), code('organisation_taken'))
  await store.linkOrganisation(owner, null)
  assert.equal((await store.signIn(identity(`After${Date.now()}`, { tenantId }))).joined, null)
})

test('sample data gives both sides something to do, with a record that checks out', async () => {
  for (const side of ['agency', 'client'] as const) {
    const { user } = await store.signIn(identity(`Judge${side}${Date.now()}`))
    const { id } = await store.createWorkspace(user.id, 'My company', side)
    const me = await store.actor(user.id, id, Date.now() / 1000)
    const { handovers } = await store.board(me)
    assert.equal(handovers.length, 5)
    assert.ok(handovers.some((h) => h.holder === side) && handovers.some((h) => h.overdue))
    for (const h of handovers) assert.deepEqual(checkEvidence(await store.evidence(me, h.id)), [])
    // Alternate turns until the first request is closed.
    let h = handovers.find((x) => x.status === 'requested')!
    for (let turn = 0; h.status !== 'closed' && turn < 10; turn++) {
      const mine = h.actions.filter((a) => !['decline', 'withdraw', 'recall', 'flag', 'extend'].includes(a))[0]
      const done = mine && mine !== 'request' ? await store.act(me, h.id, mine, h.revision, 'Done') : await store.samplePartnerTurn(me, h.id)
      h = done.handover
    }
    assert.equal(h.status, 'closed')
  }
  const real = await twoCompanies(store)
  const id = await ask(store, real.agency, real.connectionId, real.personId)
  await assert.rejects(store.samplePartnerTurn(real.agency, id), code('not_sample'))
})

test('live access never drops off the board, however much is finished', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const live = await ask(store, agency, connectionId, personId)
  await store.act(client, live, 'approve', 1, 'ok')
  await store.act(client, live, 'grant', 2, 'CHG-1')
  await db.transaction('system', (q) =>
    q(
      `INSERT INTO handover (connection_id, agency_id, client_id, person_id, person_name, system, access_level, reason, risk, due_on, status)
       SELECT connection_id, agency_id, client_id, person_id, person_name, system, access_level, reason, risk, due_on - interval '90 days', 'closed' FROM handover, generate_series(1, 620) WHERE id = $1`,
      [live],
    ),
  )
  const { handovers, older } = await store.board(client)
  assert.ok(handovers.some((h) => h.id === live))
  assert.equal(handovers.length + older, 621)
  assert.equal((await store.register(client)).length, 621)
})

test('the client can raise the risk and give more time, and neither side can lower it', async () => {
  const { agency, client, connectionId, personId } = await twoCompanies(store)
  const sly = await ask(store, agency, connectionId, personId, { accessLevel: 'System Administrator', risk: 'standard' })
  assert.equal((await store.handover(client, sly)).handover.risk, 'high')
  const id = await ask(store, agency, connectionId, personId)
  const flagged = await store.act(client, id, 'flag', 1, 'Holds customer data')
  assert.deepEqual([flagged.handover.risk, flagged.handover.status, flagged.handover.actions.includes('flag')], ['high', 'requested', false])
  const old = { ...client, signedInAt: 0 }
  await assert.rejects(store.act(old, id, 'approve', 2, 'ok'), code('step_up'))
  await store.act(client, id, 'approve', 2, 'ok')
  await store.act(client, id, 'grant', 3, 'CHG-1')
  const until = new Date(Date.now() + 9 * 86_400_000).toISOString()
  await assert.rejects(store.act(client, id, 'extend', 4, 'More', new Date().toISOString()), code('bad_input'))
  await assert.rejects(store.act(agency, id, 'extend', 4, 'More', until), code('wrong_side'))
  const more = await store.act(client, id, 'extend', 4, 'Launch moved', until)
  assert.equal(more.handover.dueOn, until)
  assert.match(more.events.at(-1)!.note, /Launch moved \(until \d{4}-\d\d-\d\d\)/)
  assert.deepEqual(checkEvidence(await store.evidence(client, id)), [])
})

test('when saving the answer fails, a repeat is refused instead of acting twice', async () => {
  const { agency, connectionId, personId } = await twoCompanies(store)
  let broken = false
  const flaky: Database = {
    close: async () => {},
    transaction: (scope, work) => db.transaction(scope, (q) => work(async (sql, params) => {
      if (broken && sql.startsWith('UPDATE idempotency')) throw new Error('connection lost')
      return q(sql, params)
    })),
  }
  const shaky = new Store(flaky)
  const send = () => shaky.once(agency.userId, 'key-lost-answer-1234', 'same', () => ask(shaky, agency, connectionId, personId))
  broken = true
  await send()
  broken = false
  await assert.rejects(send(), code('in_progress'))
  assert.equal((await store.board(agency)).handovers.length, 1)
})

test('servers that start together share one session key', async () => {
  const keys = await Promise.all([1, 2, 3].map(() => store.serverKey('session', newSessionKey)))
  assert.equal(new Set(keys).size, 1)
  assert.ok(keys[0]!.length >= 32)
  assert.notEqual(keys[0], await store.signingKey())
})

test('two codes for the same pair at the same moment connect them once', async () => {
  const one = await twoCompanies(store)
  const two = await twoCompanies(store)
  const codes = [await store.newConnectionCode(one.agency), await store.newConnectionCode(one.agency)]
  const results = await Promise.allSettled(codes.map(({ code: c }) => store.redeemCode(two.client, c)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (const r of results) if (r.status === 'rejected') assert.ok(code('already_connected')(r.reason), String(r.reason))
})
