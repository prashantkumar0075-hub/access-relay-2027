import { Router, type Request } from 'express'
import { identityFrom } from '../auth/identity.js'
import type { OrganisationAdminCheck } from '../auth/organisation.js'
import type { Store, User } from '../db/store.js'
import { AppError, badInput, forbidden } from '../domain/errors.js'
import { RULES } from '../domain/handover.js'
import * as input from '../domain/input.js'
import { ROLES, SYSTEMS, type Action, type Actor } from '../domain/types.js'
import { toCsv } from './csv.js'
import { RateLimit } from './rate-limit.js'

type Step = Exclude<Action, 'request'>
const STEPS = Object.keys(RULES) as Step[]

/** Everything under /api. By now the request has a verified, still valid SSOJet sign-in. */
export function api(store: Store, isOrganisationAdmin: OrganisationAdminCheck | null, askedAfresh: (req: Request) => boolean): Router {
  const router = Router()
  const writes = new RateLimit(120, 60_000)
  const guesses = new RateLimit(10, 10 * 60_000)

  const identity = (req: Request) => identityFrom(req.ssojet.user!, askedAfresh(req))

  async function user(req: Request): Promise<User> {
    const who = identity(req)
    return (await store.userOf(who.sub)) ?? (await store.signIn(who)).user
  }

  async function actor(req: Request): Promise<Actor> {
    return store.actor((await user(req)).id, input.uuid(req.params.workspace, 'The workspace'), identity(req).signedInAt)
  }

  /** A write: limited per person, and safe to send twice. */
  function write(path: string, work: (req: Request, body: Record<string, unknown>) => Promise<unknown>, secret = false) {
    router.post(path, async (req, res) => {
      const who = await user(req)
      writes.take(who.id)
      const key = req.get('idempotency-key') ?? ''
      if (!/^[\w-]{16,64}$/.test(key)) throw badInput('Send an Idempotency-Key header of 16 to 64 letters, digits or dashes.')
      const body = input.asBody(req.body ?? {})
      const { result, repeated } = await store.once(who.id, key, `${req.path} ${JSON.stringify(body)}`, () => work(req, body), secret)
      if (repeated) res.set('Idempotent-Replay', 'true')
      res.json(result ?? { ok: true })
    })
  }

  router.get('/me', async (req, res) => {
    const who = identity(req)
    const { user, workspaces, joined } = await store.signIn(who)
    res.json({ user: { name: user.name, email: user.email }, workspaces, joined, organisation: who.tenantName, signedInAt: who.signedInAt, systems: SYSTEMS })
  })

  write('/workspaces', async (req, body) => {
    const sample = body.sample === 'agency' || body.sample === 'client' ? body.sample : null
    return store.createWorkspace((await user(req)).id, input.text(body, 'name', 'Company name', 80), sample)
  })

  write('/invites/accept', async (req, body) => {
    const me = await user(req)
    guesses.take(me.id)
    return store.acceptInvite(me.id, identity(req), input.text(body, 'token', 'The invite', 64))
  })

  const ws = '/workspaces/:workspace'

  router.get(`${ws}/board`, async (req, res) => {
    const a = await actor(req)
    res.json({ workspace: { id: a.workspaceId, name: a.workspaceName, role: a.role }, ...(await store.board(a)) })
  })
  router.get(`${ws}/people`, async (req, res) => void res.json({ people: await store.people(await actor(req)) }))
  router.get(`${ws}/companies`, async (req, res) => void res.json({ companies: await store.companies(await actor(req)) }))
  router.get(`${ws}/team`, async (req, res) => {
    const a = await actor(req)
    const { tenantId, tenantName } = identity(req)
    const linked = await store.linkedOrganisation(a)
    res.json({
      ...(await store.team(a)),
      organisation: { name: tenantName, linked: linked !== null, yours: linked !== null && linked === tenantId, canLink: Boolean(isOrganisationAdmin && tenantId) },
    })
  })
  router.get(`${ws}/handovers/:id`, async (req, res) => void res.json(await store.handover(await actor(req), input.uuid(req.params.id, 'The handover'))))

  router.get(`${ws}/register.csv`, async (req, res) => {
    const rows = await store.register(await actor(req))
    res.attachment('access-register.csv').type('text/csv').send(toCsv(rows))
  })
  router.get(`${ws}/handovers/:id/evidence`, async (req, res) => {
    const pack = await store.evidence(await actor(req), input.uuid(req.params.id, 'The handover'))
    res.attachment(`handover-${pack.handover.id.slice(0, 8)}.json`).type('json').send(JSON.stringify(pack, null, 2) + '\n')
  })

  write(`${ws}/handovers`, async (req, body) =>
    store.request(await actor(req), {
      connectionId: input.uuid(body.connectionId, 'The client'),
      personId: input.uuid(body.personId, 'The person'),
      system: input.text(body, 'system', 'System', 60),
      accessLevel: input.note(body, 'accessLevel', 'Access needed'),
      reason: input.note(body, 'reason', 'Reason'),
      risk: input.oneOf(body, 'risk', 'Risk', ['standard', 'high']),
      dueOn: input.endDate(body, 'dueOn', Date.now()),
    }),
  )
  write(`${ws}/handovers/:id/steps`, async (req, body) => {
    const action = input.oneOf<Step>(body, 'action', 'The step', STEPS)
    return store.act(await actor(req), input.uuid(req.params.id, 'The handover'), action, input.whole(body, 'revision', 'The version'), input.note(body, 'note', NOTE_LABEL[action]),
      action === 'extend' ? input.endDate(body, 'dueOn', Date.now()) : undefined)
  })
  write(`${ws}/handovers/:id/sample-turn`, async (req) => store.samplePartnerTurn(await actor(req), input.uuid(req.params.id, 'The handover')))

  write(`${ws}/people`, async (req, body) => store.addPerson(await actor(req), input.text(body, 'name', 'Name', 80), input.text(body, 'title', 'Job title', 80)))
  write(`${ws}/people/:id/left`, async (req) => store.personLeft(await actor(req), input.uuid(req.params.id, 'The person')))

  write(`${ws}/companies/code`, async (req) => store.newConnectionCode(await actor(req)), true)
  write(`${ws}/companies/join`, async (req, body) => {
    const a = await actor(req)
    guesses.take(a.userId)
    return store.redeemCode(a, input.text(body, 'code', 'Code', 40))
  })
  write(`${ws}/companies/:id/end`, async (req) =>
    store.endConnection(await actor(req), input.uuid(req.params.id, 'The company')),
  )

  write(`${ws}/invites`, async (req, body) => store.invite(await actor(req), input.email(body, 'email'), input.oneOf(body, 'role', 'Role', ROLES)), true)
  write(`${ws}/invites/:id/cancel`, async (req) => store.cancelInvite(await actor(req), input.uuid(req.params.id, 'The invite')))
  write(`${ws}/members/:id/role`, async (req, body) =>
    store.changeRole(await actor(req), input.uuid(req.params.id, 'The person'), body.role === null ? null : input.oneOf(body, 'role', 'Role', ROLES)),
  )

  write(`${ws}/organisation`, async (req, body) => {
    const a = await actor(req)
    const { sub, tenantId } = identity(req)
    if (body.link !== true) return store.linkOrganisation(a, null)
    if (!isOrganisationAdmin || !tenantId) throw forbidden('no_organisation', 'Linking needs an SSOJet organisation and is not set up for this sign-in.')
    const isAdmin = await isOrganisationAdmin(tenantId, sub).catch(() => {
      throw new AppError(503, 'organisation_unknown', 'SSOJet could not confirm your role in the organisation. Nothing was changed.')
    })
    if (!isAdmin) throw forbidden('not_organisation_admin', 'Only an owner or admin of the organisation in SSOJet can link it.')
    return store.linkOrganisation(a, tenantId)
  })

  router.use((_req, _res, next) => next(new AppError(404, 'not_found', 'That address does not exist.')))
  return router
}

const NOTE_LABEL: Record<Step, string> = {
  flag: 'Reason',
  approve: 'Reason for approving',
  decline: 'Reason for declining',
  withdraw: 'Reason for withdrawing',
  grant: 'Ticket or note',
  extend: 'Reason for more time',
  recall: 'Reason for the recall',
  return: 'What was handed back',
  remove: 'Ticket or note',
}
