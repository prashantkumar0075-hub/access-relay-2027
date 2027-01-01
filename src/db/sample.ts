import type { Action, Actor, Handover, Risk, Side, Status } from '../domain/types.js'
import type { Query } from './database.js'

/** The two people who speak for a made-up company. Nobody can sign in as them. */
export const SAMPLE_VOICE: Record<Side, { name: string; email: string }> = {
  agency: { name: 'Farah Siddiqui', email: 'farah@northlight.example' },
  client: { name: 'Arjun Menon', email: 'arjun@meridianfoods.example' },
}

/** What a made-up partner does when its turn is played. */
export const SAMPLE_TURN: Record<Side, Partial<Record<Status, [Exclude<Action, 'request'>, string]>>> = {
  client: {
    requested: ['approve', 'Approved for this project'],
    approved: ['grant', 'CHG-2301, access switched on'],
    returned: ['remove', 'CHG-2302, user deactivated'],
  },
  agency: { active: ['return', 'Work finished'], recalled: ['return', 'Logged out everywhere and handed back'] },
}

type Step = [Action, daysAgo: number, note: string]
interface Example { person: string; system: string; accessLevel: string; risk: Risk; dueInDays: number; status: Status; steps: Step[] }

const PEOPLE = [['Kavya Iyer', 'Marketo consultant'], ['Daniel Brooks', 'Salesforce developer'], ['Neha Kulkarni', 'Paid media lead']] as const

const EXAMPLES: Example[] = [
  {
    person: 'Kavya Iyer', system: 'Marketo Engage', accessLevel: 'Admin role', risk: 'high', dueInDays: 21, status: 'requested',
    steps: [['request', 0.2, 'Move 14 nurture programs to the new lead scoring model']],
  },
  {
    person: 'Daniel Brooks', system: 'Salesforce', accessLevel: 'Campaign and lead edit permission set', risk: 'standard', dueInDays: 30, status: 'approved',
    steps: [['request', 2, 'Fix the campaign member sync before the January launch'], ['approve', 1, 'Agreed for the January launch']],
  },
  {
    person: 'Neha Kulkarni', system: 'Google Ads', accessLevel: 'Standard access, one account', risk: 'standard', dueInDays: -4, status: 'active',
    steps: [['request', 40, 'Run the festive season search campaigns'], ['approve', 39, 'Approved for the festive season'], ['grant', 38, 'CHG-2207, access switched on']],
  },
  {
    person: 'Kavya Iyer', system: 'Marketing Cloud', accessLevel: 'Content Builder editor', risk: 'standard', dueInDays: 3, status: 'returned',
    steps: [['request', 25, 'Build three onboarding emails'], ['approve', 24, 'Approved for the onboarding project'], ['grant', 24, 'CHG-2231, access switched on'], ['return', 1, 'Emails delivered and saved logins cleared']],
  },
  {
    person: 'Daniel Brooks', system: 'Salesforce', accessLevel: 'Read-only report access', risk: 'standard', dueInDays: -12, status: 'closed',
    steps: [['request', 60, 'Quarterly pipeline review'], ['approve', 59, 'Approved for the review'], ['grant', 59, 'CHG-2158, access switched on'], ['return', 14, 'Review finished'], ['remove', 13, 'CHG-2260, user deactivated']],
  },
]

export type AddEvent = (handoverId: string, side: Side, actor: Actor, action: Action, note: string, at: number) => Promise<void>

/** Fills a new workspace with a made-up partner, so one person can try every step alone. */
export async function addSample(q: Query, mine: { id: string; name: string; side: Side }, now: number, addEvent: AddEvent): Promise<void> {
  const one = async (sql: string, params: unknown[]) => String((await q<{ id: string }>(`${sql} RETURNING id`, params))[0]!.id)
  const day = 86_400_000
  const at = (days: number) => new Date(now + days * day).toISOString()
  const partnerName = mine.side === 'client' ? 'Northlight Digital' : 'Meridian Foods'
  const partner = await one(`INSERT INTO workspace (name, sample) VALUES ($1, true)`, [partnerName])
  const ids: Record<Side, string> = mine.side === 'agency' ? { agency: mine.id, client: partner } : { agency: partner, client: mine.id }
  const voice = (side: Side): Actor => ({
    ...SAMPLE_VOICE[side], userId: '', role: 'operator', signedInAt: 0, workspaceId: ids[side], workspaceName: side === mine.side ? mine.name : partnerName,
  })
  const voices: Record<Side, Actor> = { agency: voice('agency'), client: voice('client') }
  const connection = await one(`INSERT INTO connection (agency_id, client_id) VALUES ($1,$2)`, [ids.agency, ids.client])
  const people = new Map<string, string>()
  for (const [name, title] of PEOPLE) people.set(name, await one(`INSERT INTO person (workspace_id, name, title) VALUES ($1,$2,$3)`, [ids.agency, name, title]))

  for (const x of EXAMPLES) {
    const noteOf = (action: Action): Handover['grantRef'] => x.steps.find(([a]) => a === action)?.[2] ?? null
    const id = await one(
      `INSERT INTO handover (connection_id, agency_id, client_id, person_id, person_name, system, access_level, reason, risk, due_on, status, revision, grant_ref, removal_ref, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [connection, ids.agency, ids.client, people.get(x.person), x.person, x.system, x.accessLevel, noteOf('request'), x.risk, at(x.dueInDays), x.status, x.steps.length, noteOf('grant'), noteOf('remove'), at(-x.steps[0]![1])],
    )
    for (const [action, daysAgo, note] of x.steps) {
      const side: Side = action === 'request' || action === 'return' ? 'agency' : 'client'
      await addEvent(id, side, voices[side], action, note, now - daysAgo * day)
    }
  }
}
