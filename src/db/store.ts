import { createHash, randomBytes } from 'node:crypto'
import { AppError, badInput, conflict, forbidden, notFound } from '../domain/errors.js'
import { allowedActions, holder, isLapsed, isOverdue, LIVE, needsStepUp, nextStatus, sideOf } from '../domain/handover.js'
import { issueEvidence, newSigningKey, seal, type EvidencePack } from '../domain/ledger.js'
import type { Action, Actor, Handover, LedgerEvent, Risk, Role, Side, Status } from '../domain/types.js'
import type { Database, Query, Row } from './database.js'

const INVITE_DAYS = 7
const CODE_DAYS = 7
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const iso = (v: unknown) => (v instanceof Date ? v : new Date(String(v))).toISOString()
const later = (now: number, days: number) => new Date(now + days * 86_400_000).toISOString()

export interface Identity {
  sub: string
  email: string
  emailVerified: boolean
  name: string
  tenantId: string | null
  tenantName: string | null
  signedInAt: number
}

export interface User { id: string; email: string; name: string }
export interface WorkspaceSummary { id: string; name: string; role: Role }

export interface HandoverView extends Omit<Handover, 'agencyId' | 'clientId' | 'connectionId' | 'personId'> {
  side: Side
  partner: string
  holder: Side | null
  overdue: boolean
  lapsed: boolean
  actions: Action[]
  needsStepUp: boolean
  /** The other company is made-up sample data, and its turn can be played. */
  samplePartner: boolean
  /** False when the client removed the access without waiting for the agency. */
  handedBack: boolean
}

const SAMPLE_VOICE: Record<Side, string> = { agency: 'Farah Siddiqui', client: 'Arjun Menon' }
const SAMPLE_TURNS: Record<Side, Partial<Record<Status, [Exclude<Action, 'request'>, string]>>> = {
  client: {
    requested: ['approve', 'Approved for this project'],
    approved: ['grant', 'CHG-2301, access switched on'],
    returned: ['remove', 'CHG-2302, user deactivated'],
  },
  agency: { active: ['return', 'Work finished'], recalled: ['return', 'Logged out everywhere and handed back'] },
}

const HANDOVER_COLUMNS = `h.*, a.name AS agency_name, c.name AS client_name,
  CASE WHEN h.agency_id = current_workspace() THEN c.sample ELSE a.sample END AS partner_sample,
  EXISTS (SELECT 1 FROM handover_event e WHERE e.handover_id = h.id AND e.action = 'return') AS handed_back`
const HANDOVER_FROM = `handover h JOIN workspace a ON a.id = h.agency_id JOIN workspace c ON c.id = h.client_id`

type Loaded = Handover & { partnerSample: boolean; handedBack: boolean }

function toHandover(r: Row): Loaded {
  return {
    id: String(r.id), connectionId: String(r.connection_id), agencyId: String(r.agency_id), clientId: String(r.client_id),
    agencyName: String(r.agency_name), clientName: String(r.client_name), personId: String(r.person_id), personName: String(r.person_name),
    system: String(r.system), accessLevel: String(r.access_level), reason: String(r.reason), risk: r.risk as Risk, dueOn: iso(r.due_on),
    status: r.status as Status, revision: Number(r.revision), grantRef: (r.grant_ref as string | null) ?? null,
    removalRef: (r.removal_ref as string | null) ?? null, createdAt: iso(r.created_at), partnerSample: Boolean(r.partner_sample), handedBack: Boolean(r.handed_back),
  }
}

function toEvent(r: Row): LedgerEvent {
  return {
    seq: Number(r.seq), at: String(r.at), side: r.side as Side, company: String(r.company), actor: String(r.actor),
    action: r.action as Action, note: String(r.note), prev: String(r.prev), digest: String(r.digest),
  }
}

export class Store {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- People and companies ------------------------------------------------

  /** Records who signed in, and lists the companies they can open. */
  signIn(who: Identity): Promise<{ user: User; workspaces: WorkspaceSummary[]; joined: string | null }> {
    return this.db.transaction('system', async (q) => {
      const user = first(
        await q<Row>(
          `INSERT INTO app_user (sub, email, name) VALUES ($1,$2,$3)
           ON CONFLICT (sub) DO UPDATE SET email = excluded.email, name = excluded.name RETURNING id, email, name`,
          [who.sub, who.email, who.name],
        ),
      ) as unknown as User
      let joined: string | null = null
      // Someone arriving through a company's own SSOJet organisation joins it with the least access.
      if (who.tenantId) {
        const rows = await q<{ name: string }>(
          `INSERT INTO membership (workspace_id, user_id, role)
             SELECT id, $2, 'auditor' FROM workspace WHERE ssojet_tenant_id = $1
           ON CONFLICT DO NOTHING RETURNING (SELECT name FROM workspace w WHERE w.id = membership.workspace_id) AS name`,
          [who.tenantId, user.id],
        )
        joined = rows[0]?.name ?? null
      }
      const workspaces = await q<Row>(
        `SELECT w.id, w.name, m.role FROM membership m JOIN workspace w ON w.id = m.workspace_id WHERE m.user_id = $1 ORDER BY m.joined_at, w.name`,
        [user.id],
      )
      return { user, workspaces: workspaces as unknown as WorkspaceSummary[], joined }
    })
  }

  /** The person behind an SSOJet subject. They exist once `signIn` has run. */
  userOf(sub: string): Promise<User | null> {
    return this.db.transaction('system', async (q) => ((await q<Row>(`SELECT id, email, name FROM app_user WHERE sub = $1`, [sub]))[0] as unknown as User) ?? null)
  }

  actor(userId: string, workspaceId: string, signedInAt: number): Promise<Actor> {
    return this.db.transaction('system', async (q) => {
      const [r] = await q<Row>(
        `SELECT u.name AS user_name, w.name AS workspace_name, m.role FROM membership m
           JOIN workspace w ON w.id = m.workspace_id JOIN app_user u ON u.id = m.user_id
         WHERE m.user_id = $1 AND m.workspace_id = $2`,
        [userId, workspaceId],
      )
      // The same answer whether the workspace is missing or simply not theirs.
      if (!r) throw new AppError(404, 'not_found', 'You do not have a workspace with that address.')
      return { userId, name: String(r.user_name), workspaceId, workspaceName: String(r.workspace_name), role: r.role as Role, signedInAt }
    })
  }

  createWorkspace(userId: string, name: string, tenantId: string | null, sampleSide: Side | null): Promise<{ id: string }> {
    return this.db.transaction('system', async (q) => {
      const [count] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM membership WHERE user_id = $1 AND role = 'owner'`, [userId])
      if ((count?.n ?? 0) >= 10) throw conflict('too_many', 'You already own 10 workspaces.')
      const [taken] = tenantId ? await q(`SELECT 1 FROM workspace WHERE ssojet_tenant_id = $1`, [tenantId]) : []
      const { id } = first(
        await q<{ id: string }>(`INSERT INTO workspace (name, ssojet_tenant_id) VALUES ($1,$2) RETURNING id`, [name, taken ? null : tenantId]),
      )
      await q(`INSERT INTO membership (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [id, userId])
      if (sampleSide) await this.addSample(q, id, name, sampleSide)
      return { id }
    })
  }

  team(actor: Actor) {
    return this.scoped(actor, async (q) => ({
      members: (
        await q<Row>(
          `SELECT u.id, u.name, u.email, m.role FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.workspace_id = $1 ORDER BY m.joined_at`,
          [actor.workspaceId],
        )
      ).map((m) => ({ ...m, you: m.id === actor.userId })),
      invites:
        actor.role === 'owner'
          ? (
              await q<Row>(
                `SELECT id, email, role, expires_at FROM invite WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > $2 ORDER BY created_at`,
                [actor.workspaceId, new Date(this.now()).toISOString()],
              )
            ).map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: iso(i.expires_at) }))
          : [],
    }))
  }

  /** Returns the one-time token. Only its hash is stored, so it cannot be shown again. */
  invite(actor: Actor, email: string, role: Role): Promise<{ token: string }> {
    must(actor, 'owner')
    return this.scoped(actor, async (q) => {
      const [member] = await q(
        `SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.workspace_id = $1 AND u.email = $2`,
        [actor.workspaceId, email],
      )
      if (member) throw conflict('already_member', 'That person is already in this workspace.')
      const token = randomBytes(24).toString('base64url')
      await q(`DELETE FROM invite WHERE workspace_id = $1 AND email = $2 AND accepted_at IS NULL`, [actor.workspaceId, email])
      await q(`INSERT INTO invite (workspace_id, email, role, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5)`, [
        actor.workspaceId, email, role, hash(token), later(this.now(), INVITE_DAYS),
      ])
      return { token }
    })
  }

  cancelInvite(actor: Actor, id: string): Promise<void> {
    must(actor, 'owner')
    return this.scoped(actor, async (q) => {
      const gone = await q(`DELETE FROM invite WHERE id = $1 AND workspace_id = $2 AND accepted_at IS NULL RETURNING id`, [id, actor.workspaceId])
      if (!gone.length) throw notFound('That invite')
    })
  }

  acceptInvite(userId: string, who: Pick<Identity, 'email' | 'emailVerified'>, token: string): Promise<{ id: string }> {
    return this.db.transaction('system', async (q) => {
      const [i] = await q<Row>(`SELECT * FROM invite WHERE token_hash = $1 FOR UPDATE`, [hash(token)])
      if (!i || i.accepted_at || Date.parse(iso(i.expires_at)) <= this.now()) {
        throw new AppError(410, 'invite_over', 'This invite was used, cancelled or has expired. Ask for a new one.')
      }
      if (!who.emailVerified || i.email !== who.email) {
        throw forbidden('other_email', 'This invite is for a different email address. Sign in with the address it was sent to.')
      }
      await q(`INSERT INTO membership (workspace_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [i.workspace_id, userId, i.role])
      await q(`UPDATE invite SET accepted_at = $2 WHERE id = $1`, [i.id, new Date(this.now()).toISOString()])
      return { id: String(i.workspace_id) }
    })
  }

  changeRole(actor: Actor, userId: string, role: Role | null): Promise<void> {
    must(actor, 'owner')
    return this.scoped(actor, async (q) => {
      const owners = await q<{ user_id: string }>(`SELECT user_id FROM membership WHERE workspace_id = $1 AND role = 'owner' FOR UPDATE`, [actor.workspaceId])
      if (role !== 'owner' && owners.length === 1 && owners[0]?.user_id === userId) {
        throw conflict('last_owner', 'A workspace needs at least one owner. Make someone else an owner first.')
      }
      const changed = role
        ? await q(`UPDATE membership SET role = $3 WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id`, [actor.workspaceId, userId, role])
        : await q(`DELETE FROM membership WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id`, [actor.workspaceId, userId])
      if (!changed.length) throw notFound('That person')
    })
  }

  // ---- Agencies and clients -------------------------------------------------

  companies(actor: Actor) {
    return this.scoped(actor, async (q) => {
      const rows = await q<Row>(
        `SELECT k.id, k.agency_id, k.client_id, k.ended_at, k.code_expires_at, a.name AS agency_name, c.name AS client_name,
                coalesce(a.sample, false) OR coalesce(c.sample, false) AS sample,
                (SELECT count(*)::int FROM handover h WHERE h.connection_id = k.id AND h.status = ANY($2)) AS live
           FROM connection k JOIN workspace a ON a.id = k.agency_id LEFT JOIN workspace c ON c.id = k.client_id
          WHERE $1 IN (k.agency_id, k.client_id) ORDER BY k.created_at`,
        [actor.workspaceId, LIVE],
      )
      return rows
        .filter((r) => r.client_id || Date.parse(iso(r.code_expires_at)) > this.now())
        .map((r) => {
          const side: Side = r.agency_id === actor.workspaceId ? 'agency' : 'client'
          return {
            id: String(r.id), side, partner: (side === 'agency' ? r.client_name : r.agency_name) as string | null,
            pending: !r.client_id, ended: Boolean(r.ended_at), live: Number(r.live), sample: Boolean(r.sample),
            codeExpiresAt: r.client_id ? null : iso(r.code_expires_at),
          }
        })
    })
  }

  /** The agency makes a code. Whoever redeems it becomes the client. */
  newConnectionCode(actor: Actor): Promise<{ code: string }> {
    must(actor, 'owner')
    return this.scoped(actor, async (q) => {
      // About 59 bits, in letters that are hard to mix up when read aloud.
      const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
      const raw = [...randomBytes(12)].map((b) => letters[b % letters.length]).join('')
      await q(`INSERT INTO connection (agency_id, code_hash, code_expires_at) VALUES ($1,$2,$3)`, [
        actor.workspaceId, hash(raw), later(this.now(), CODE_DAYS),
      ])
      return { code: raw.match(/.{4}/g)!.join('-') }
    })
  }

  redeemCode(actor: Actor, code: string): Promise<{ partner: string }> {
    must(actor, 'owner')
    return this.db.transaction('system', async (q) => {
      const [k] = await q<Row>(
        `SELECT k.id, k.agency_id, a.name FROM connection k JOIN workspace a ON a.id = k.agency_id
          WHERE k.code_hash = $1 AND k.client_id IS NULL AND k.code_expires_at > $2 FOR UPDATE OF k`,
        [hash(code.toUpperCase().replace(/[^A-Z0-9]/g, '')), new Date(this.now()).toISOString()],
      )
      if (!k) throw new AppError(410, 'code_over', 'That code was already used or has expired. Ask the agency for a new one.')
      if (k.agency_id === actor.workspaceId) throw badInput('This is your own code. Your client enters it in their workspace.')
      const [pair] = await q(`SELECT 1 FROM connection WHERE agency_id = $1 AND client_id = $2 AND ended_at IS NULL`, [k.agency_id, actor.workspaceId])
      if (pair) throw conflict('already_connected', 'You are already connected to this agency.')
      await q(`UPDATE connection SET client_id = $2, code_hash = NULL, code_expires_at = NULL WHERE id = $1`, [k.id, actor.workspaceId])
      return { partner: String(k.name) }
    })
  }

  /** Ends the work with a partner and recalls every live access under it, in one step. */
  endConnection(actor: Actor, id: string, reason: string): Promise<{ recalled: number; stopped: number }> {
    must(actor, 'owner')
    return this.scoped(actor, async (q) => {
      const [k] = await q<Row>(`UPDATE connection SET ended_at = $3 WHERE id = $1 AND $2 IN (agency_id, client_id) AND ended_at IS NULL RETURNING id`, [
        id, actor.workspaceId, new Date(this.now()).toISOString(),
      ])
      if (!k) throw notFound('That company')
      return this.recallAll(q, actor, 'h.connection_id = $1', [id], `Work together ended: ${reason}`)
    })
  }

  // ---- The agency's people --------------------------------------------------

  people(actor: Actor) {
    return this.scoped(actor, async (q) =>
      (
        await q<Row>(
          `SELECT p.id, p.name, p.title, p.left_at,
                  (SELECT count(*)::int FROM handover h WHERE h.person_id = p.id AND h.status = ANY($2)) AS live,
                  (SELECT count(DISTINCT h.client_id)::int FROM handover h WHERE h.person_id = p.id AND h.status = ANY($2)) AS clients
             FROM person p WHERE p.workspace_id = $1 ORDER BY p.left_at IS NOT NULL, p.name`,
          [actor.workspaceId, LIVE],
        )
      ).map((p) => ({ id: p.id, name: p.name, title: p.title, left: Boolean(p.left_at), live: p.live, clients: p.clients })),
    )
  }

  addPerson(actor: Actor, name: string, title: string): Promise<{ id: string }> {
    must(actor, 'operator')
    return this.scoped(actor, async (q) =>
      first(await q<{ id: string }>(`INSERT INTO person (workspace_id, name, title) VALUES ($1,$2,$3) RETURNING id`, [actor.workspaceId, name, title])),
    )
  }

  /** One leaver, every client: recalls all of their live access and stops what is pending. */
  personLeft(actor: Actor, id: string): Promise<{ recalled: number; stopped: number }> {
    must(actor, 'operator')
    return this.scoped(actor, async (q) => {
      const [p] = await q<{ name: string }>(`UPDATE person SET left_at = $3 WHERE id = $1 AND workspace_id = $2 AND left_at IS NULL RETURNING name`, [
        id, actor.workspaceId, new Date(this.now()).toISOString(),
      ])
      if (!p) throw notFound('That person')
      return this.recallAll(q, actor, 'h.person_id = $1', [id], `${p.name} is leaving ${actor.workspaceName}`)
    })
  }

  private async recallAll(q: Query, actor: Actor, where: string, params: unknown[], note: string) {
    const rows = await q<Row>(
      `SELECT ${HANDOVER_COLUMNS} FROM ${HANDOVER_FROM} WHERE ${where} AND h.status IN ('requested','approved','active') ORDER BY h.created_at FOR UPDATE OF h`,
      params,
    )
    let recalled = 0
    let stopped = 0
    for (const h of rows.map(toHandover)) {
      const side = sideOf(h, actor.workspaceId)
      if (h.status === 'active') {
        await this.record(q, actor, h, side, 'recall', 'recalled', note)
        recalled++
      } else {
        const [action, status] = side === 'agency' ? (['withdraw', 'withdrawn'] as const) : (['decline', 'declined'] as const)
        await this.record(q, actor, h, side, action, status, note)
        stopped++
      }
    }
    return { recalled, stopped }
  }

  // ---- Handovers --------------------------------------------------------------

  /** `asks` is false for a company that is only ever a client, which never asks for access. */
  board(actor: Actor): Promise<{ asks: boolean; handovers: HandoverView[] }> {
    return this.scoped(actor, async (q) => ({
      asks: !(await q(`SELECT 1 FROM connection WHERE client_id = $1 LIMIT 1`, [actor.workspaceId])).length || (await q(`SELECT 1 FROM connection WHERE agency_id = $1 LIMIT 1`, [actor.workspaceId])).length > 0,
      handovers: (
        await q<Row>(`SELECT ${HANDOVER_COLUMNS} FROM ${HANDOVER_FROM} WHERE $1 IN (h.agency_id, h.client_id) ORDER BY h.due_on LIMIT 500`, [actor.workspaceId])
      ).map((r) => this.view(toHandover(r), actor)),
    }))
  }

  handover(actor: Actor, id: string): Promise<{ handover: HandoverView; events: LedgerEvent[] }> {
    return this.scoped(actor, async (q) => {
      const { handover, events } = await this.load(q, actor, id)
      return { handover: this.view(handover, actor), events }
    })
  }

  evidence(actor: Actor, id: string): Promise<EvidencePack> {
    return this.scoped(actor, (q) => this.load(q, actor, id)).then(async ({ handover: { partnerSample: _s, handedBack: _b, ...handover }, events }) =>
      issueEvidence(handover, events, await this.signingKey(), this.now()),
    )
  }

  signingKey(): Promise<string> {
    return this.db.transaction('system', async (q) => {
      await q(`INSERT INTO server_key (name, value) VALUES ('evidence', $1) ON CONFLICT DO NOTHING`, [newSigningKey()])
      return first(await q<{ value: string }>(`SELECT value FROM server_key WHERE name = 'evidence'`)).value
    })
  }

  request(
    actor: Actor,
    input: { connectionId: string; personId: string; system: string; accessLevel: string; reason: string; risk: Risk; dueOn: string },
  ): Promise<{ id: string }> {
    must(actor, 'operator')
    return this.scoped(actor, async (q) => {
      const [k] = await q<Row>(
        `SELECT k.agency_id, k.client_id, c.name AS client_name FROM connection k JOIN workspace c ON c.id = k.client_id WHERE k.id = $1 AND k.ended_at IS NULL FOR SHARE OF k`,
        [input.connectionId],
      )
      if (!k) throw notFound('That client')
      if (k.agency_id !== actor.workspaceId) throw forbidden('wrong_side', 'Only the agency can ask for access.')
      const [p] = await q<Row>(`SELECT name, left_at FROM person WHERE id = $1 AND workspace_id = $2 FOR SHARE`, [input.personId, actor.workspaceId])
      if (!p) throw notFound('That person')
      if (p.left_at) throw conflict('person_left', `${p.name} has left, so they cannot be given access.`)
      const { id } = first(
        await q<{ id: string }>(
          `INSERT INTO handover (connection_id, agency_id, client_id, person_id, person_name, system, access_level, reason, risk, due_on, status, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'requested',$11) RETURNING id`,
          [input.connectionId, k.agency_id, k.client_id, input.personId, p.name, input.system, input.accessLevel, input.reason, input.risk, input.dueOn, new Date(this.now()).toISOString()],
        ),
      )
      await this.addEvent(q, id, null, { side: 'agency', actor, action: 'request', note: input.reason })
      return { id }
    })
  }

  act(actor: Actor, id: string, action: Exclude<Action, 'request'>, revision: number, note: string): Promise<{ handover: HandoverView; events: LedgerEvent[] }> {
    must(actor, 'operator')
    return this.scoped(actor, async (q) => {
      const { handover, side } = await this.load(q, actor, id, true)
      const [other] = await q(`SELECT 1 FROM handover_event WHERE handover_id = $1 AND actor_user_id = $2 AND side <> $3 LIMIT 1`, [id, actor.userId, side])
      const status = nextStatus({ handover, action, side, revision, actedForOtherSide: Boolean(other), signedInAt: actor.signedInAt, now: this.now() })
      await this.record(q, actor, handover, side, action, status, note)
      const after = await this.load(q, actor, id)
      return { handover: this.view(after.handover, actor), events: after.events }
    })
  }

  /**
   * Lets the made-up partner take its turn, so one person can see a whole handover.
   * It works only when the other company is sample data, which has no members.
   */
  samplePartnerTurn(actor: Actor, id: string): Promise<{ handover: HandoverView; events: LedgerEvent[] }> {
    must(actor, 'operator')
    return this.scoped(actor, async (q) => {
      const { handover, side } = await this.load(q, actor, id, true)
      const other: Side = side === 'agency' ? 'client' : 'agency'
      const partnerId = other === 'agency' ? handover.agencyId : handover.clientId
      const [partner] = await q<Row>(`SELECT name FROM workspace WHERE id = $1 AND sample`, [partnerId])
      if (!partner) throw forbidden('not_sample', 'Only a sample company can have its turn played for it.')
      const turn = SAMPLE_TURNS[other][handover.status]
      if (!turn) throw conflict('not_their_turn', `${partner.name} has nothing to do on this handover right now.`)
      const [action, note] = turn
      const status = nextStatus({
        handover, action, side: other, revision: handover.revision, actedForOtherSide: false, signedInAt: this.now() / 1000, now: this.now(),
      })
      const voice: Actor = {
        userId: '', name: SAMPLE_VOICE[other], role: 'operator', signedInAt: 0, workspaceId: partnerId, workspaceName: String(partner.name),
      }
      await this.record(q, voice, handover, other, action, status, note)
      const after = await this.load(q, actor, id)
      return { handover: this.view(after.handover, actor), events: after.events }
    })
  }

  private async load(q: Query, actor: Actor, id: string, lock = false) {
    const [r] = await q<Row>(`SELECT ${HANDOVER_COLUMNS} FROM ${HANDOVER_FROM} WHERE h.id = $1${lock ? ' FOR UPDATE OF h' : ''}`, [id])
    if (!r) throw notFound('That handover')
    const handover = toHandover(r)
    const events = (await q<Row>(`SELECT * FROM handover_event WHERE handover_id = $1 ORDER BY seq`, [id])).map(toEvent)
    return { handover, events, side: sideOf(handover, actor.workspaceId) }
  }

  private async record(q: Query, actor: Actor, h: Handover, side: Side, action: Action, status: Status, note: string): Promise<void> {
    const [last] = await q<Row>(`SELECT * FROM handover_event WHERE handover_id = $1 ORDER BY seq DESC LIMIT 1`, [h.id])
    await this.addEvent(q, h.id, last ? toEvent(last) : null, { side, actor, action, note })
    await q(
      `UPDATE handover SET status = $2, revision = revision + 1,
              grant_ref = CASE WHEN $3 = 'grant' THEN $4 ELSE grant_ref END,
              removal_ref = CASE WHEN $3 = 'remove' THEN $4 ELSE removal_ref END WHERE id = $1`,
      [h.id, status, action, note],
    )
  }

  private async addEvent(q: Query, handoverId: string, last: LedgerEvent | null, e: { side: Side; actor: Actor; action: Action; note: string; at?: number }) {
    const sealed = seal(handoverId, last, {
      at: new Date(e.at ?? this.now()).toISOString(), side: e.side, company: e.actor.workspaceName, actor: e.actor.name, action: e.action, note: e.note,
    })
    await q(
      `INSERT INTO handover_event (handover_id, seq, at, side, company, actor, actor_user_id, action, note, prev, digest) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [handoverId, sealed.seq, sealed.at, sealed.side, sealed.company, sealed.actor, e.actor.userId || null, sealed.action, sealed.note, sealed.prev, sealed.digest],
    )
    return sealed
  }

  private view(h: Loaded, actor: Actor): HandoverView {
    const now = this.now()
    const side = sideOf(h, actor.workspaceId)
    const { agencyId: _a, clientId: _c, connectionId: _k, personId: _p, partnerSample, ...shown } = h
    return {
      ...shown, side, samplePartner: partnerSample, partner: side === 'agency' ? h.clientName : h.agencyName, holder: holder(h, now), overdue: isOverdue(h, now), lapsed: isLapsed(h, now),
      actions: actor.role === 'auditor' ? [] : allowedActions(h, side, now),
      needsStepUp: h.status === 'requested' && side === 'client' && needsStepUp(h.risk, actor.signedInAt, now),
    }
  }

  // ---- Repeated requests ------------------------------------------------------

  /**
   * Runs `work` once per key. A repeat gets the first answer. A failure clears the
   * key, so a corrected request can use it again. With `secret`, the answer holds a
   * one-time code, so it is not kept and a repeat is told to make a new one.
   */
  async once<T>(userId: string, key: string, fingerprint: string, work: () => Promise<T>, secret = false): Promise<{ result: T; repeated: boolean }> {
    const print = hash(fingerprint)
    const claimed = await this.db.transaction('system', async (q) => {
      await q(`DELETE FROM idempotency WHERE user_id = $1 AND created_at < now() - interval '1 day'`, [userId])
      const rows = await q(`INSERT INTO idempotency (user_id, key, fingerprint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key`, [userId, key, print])
      if (rows.length) return null
      return first(await q<Row>(`SELECT fingerprint, response FROM idempotency WHERE user_id = $1 AND key = $2`, [userId, key]))
    })
    if (claimed) {
      if (claimed.fingerprint !== print) throw conflict('key_reused', 'This request key was already used for something else.')
      if (claimed.response === null) throw conflict('in_progress', 'The same request is still being handled. Check the board before you try again.')
      if (secret) throw conflict('shown_once', 'That was already created, and it can be shown only once. Make a new one.')
      return { result: JSON.parse(String(claimed.response)) as T, repeated: true }
    }
    try {
      const result = await work()
      await this.db.transaction('system', (q) => q(`UPDATE idempotency SET response = $3 WHERE user_id = $1 AND key = $2`, [userId, key, secret ? 'null' : JSON.stringify(result ?? null)]))
      return { result, repeated: false }
    } catch (e) {
      await this.db.transaction('system', (q) => q(`DELETE FROM idempotency WHERE user_id = $1 AND key = $2`, [userId, key])).catch(() => {})
      throw e
    }
  }

  private scoped<T>(actor: Actor, work: (q: Query) => Promise<T>): Promise<T> {
    return this.db.transaction({ workspaceId: actor.workspaceId }, work)
  }

  // ---- Sample data ------------------------------------------------------------

  /**
   * Fills a new workspace with a made-up partner, so one person can try every step
   * of their own side. Nobody can sign in to the partner: it has no members.
   */
  private async addSample(q: Query, workspaceId: string, workspaceName: string, side: Side): Promise<void> {
    const partnerName = side === 'client' ? 'Northlight Digital' : 'Meridian Foods'
    const partner = first(await q<{ id: string }>(`INSERT INTO workspace (name, sample) VALUES ($1, true) RETURNING id`, [partnerName])).id
    const agencyId = side === 'agency' ? workspaceId : partner
    const clientId = side === 'client' ? workspaceId : partner
    const connection = first(await q<{ id: string }>(`INSERT INTO connection (agency_id, client_id) VALUES ($1,$2) RETURNING id`, [agencyId, clientId])).id
    const now = this.now()
    const day = 86_400_000
    const voice = (s: Side, name: string): Actor => ({
      userId: '', name, role: 'operator', signedInAt: 0, workspaceId: s === 'agency' ? agencyId : clientId,
      workspaceName: s === side ? workspaceName : partnerName,
    })
    const agency = voice('agency', SAMPLE_VOICE.agency)
    const client = voice('client', SAMPLE_VOICE.client)
    const people = new Map<string, string>()
    for (const [name, title] of [['Kavya Iyer', 'Marketo consultant'], ['Daniel Brooks', 'Salesforce developer'], ['Neha Kulkarni', 'Paid media lead']] as const) {
      people.set(name, first(await q<{ id: string }>(`INSERT INTO person (workspace_id, name, title) VALUES ($1,$2,$3) RETURNING id`, [agencyId, name, title])).id)
    }
    type Step = [Action, number, string]
    const add = async (person: string, system: string, level: string, risk: Risk, dueInDays: number, status: Status, steps: Step[]) => {
      const reason = steps[0]![2]
      const grant = steps.find(([a]) => a === 'grant')?.[2] ?? null
      const removal = steps.find(([a]) => a === 'remove')?.[2] ?? null
      const { id } = first(
        await q<{ id: string }>(
          `INSERT INTO handover (connection_id, agency_id, client_id, person_id, person_name, system, access_level, reason, risk, due_on, status, revision, grant_ref, removal_ref, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [connection, agencyId, clientId, people.get(person), person, system, level, reason, risk, new Date(now + dueInDays * day).toISOString(), status, steps.length, grant, removal, new Date(now - steps[0]![1] * day).toISOString()],
        ),
      )
      let last: LedgerEvent | null = null
      for (const [action, daysAgo, note] of steps) {
        const s: Side = action === 'request' || action === 'return' || action === 'withdraw' ? 'agency' : 'client'
        last = await this.addEvent(q, id, last, { side: s, actor: s === 'agency' ? agency : client, action, note, at: now - daysAgo * day })
      }
    }
    await add('Kavya Iyer', 'Marketo Engage', 'Admin role', 'high', 21, 'requested', [
      ['request', 0.2, 'Move 14 nurture programs to the new lead scoring model'],
    ])
    await add('Daniel Brooks', 'Salesforce', 'Campaign and lead edit permission set', 'standard', 30, 'approved', [
      ['request', 2, 'Fix the campaign member sync before the January launch'],
      ['approve', 1, 'Agreed for the January launch'],
    ])
    await add('Neha Kulkarni', 'Google Ads', 'Standard access, one account', 'standard', -4, 'active', [
      ['request', 40, 'Run the festive season search campaigns'],
      ['approve', 39, 'Approved for the festive season'],
      ['grant', 38, 'CHG-2207, access switched on'],
    ])
    await add('Kavya Iyer', 'Marketing Cloud', 'Content Builder editor', 'standard', 3, 'returned', [
      ['request', 25, 'Build three onboarding emails'],
      ['approve', 24, 'Approved for the onboarding project'],
      ['grant', 24, 'CHG-2231, access switched on'],
      ['return', 1, 'Emails delivered and saved log-ins cleared'],
    ])
    await add('Daniel Brooks', 'Salesforce', 'Read-only report access', 'standard', -12, 'closed', [
      ['request', 60, 'Quarterly pipeline review'],
      ['approve', 59, 'Approved for the review'],
      ['grant', 59, 'CHG-2158, access switched on'],
      ['return', 14, 'Review finished'],
      ['remove', 13, 'CHG-2260, user deactivated'],
    ])
  }
}

function first<T>(rows: T[]): T {
  const [row] = rows
  if (row === undefined) throw new Error('The database returned no row where one was expected.')
  return row
}

const RANK: Record<Role, number> = { auditor: 0, operator: 1, owner: 2 }
function must(actor: Actor, role: Role): void {
  if (RANK[actor.role] < RANK[role]) {
    throw forbidden('role', role === 'owner' ? 'Only an owner of this workspace can do that.' : 'Auditors can read everything here but cannot change it.')
  }
}
