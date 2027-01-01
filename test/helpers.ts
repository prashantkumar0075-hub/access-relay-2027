import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { embeddedDatabase, serverDatabase, type Database } from '../src/db/database.js'
import { Store, type Identity } from '../src/db/store.js'
import type { Actor, Role, Side } from '../src/domain/types.js'

/** Real Postgres when TEST_DATABASE_URL is set (CI does this), and the built-in one otherwise. */
export const onPostgres = Boolean(process.env.TEST_DATABASE_URL)

export async function openDatabase(): Promise<Database> {
  const url = process.env.TEST_DATABASE_URL
  if (!url) return embeddedDatabase()
  const name = `relay_test_${randomBytes(6).toString('hex')}`
  const admin = new pg.Client({ connectionString: url })
  await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  const own = new URL(url)
  own.pathname = `/${name}`
  return serverDatabase(own.toString())
}

export const identity = (name: string, change: Partial<Identity> = {}): Identity => ({
  sub: `test|${name}`, email: `${name.toLowerCase()}@example.com`, emailVerified: true, name, tenantId: null, tenantName: null, signedInAt: Math.floor(Date.now() / 1000), ...change,
})

/** An agency and a client that already work together, with one person ready to be given access. */
export async function twoCompanies(store: Store) {
  const join = async (name: string, company: string) => {
    const { user } = await store.signIn(identity(name))
    const { id } = await store.createWorkspace(user.id, company, null, null)
    return store.actor(user.id, id, Date.now() / 1000)
  }
  const tag = randomBytes(3).toString('hex')
  const agency = await join(`Asha${tag}`, 'Brightlane')
  const client = await join(`Meera${tag}`, 'Kestrel Foods')
  const connectionId = await connect(store, agency, client)
  const { id: personId } = await store.addPerson(agency, 'Kavya Iyer', 'Marketo consultant')
  return { agency, client, connectionId, personId }
}

export async function connect(store: Store, agency: Actor, client: Actor): Promise<string> {
  const { code } = await store.newConnectionCode(agency)
  await store.redeemCode(client, code)
  return (await store.companies(client)).at(-1)!.id
}

export const ask = (store: Store, agency: Actor, connectionId: string, personId: string, change = {}) =>
  store.request(agency, { connectionId, personId, system: 'Salesforce', accessLevel: 'Read only', reason: 'Quarterly review', risk: 'standard', dueOn: new Date(Date.now() + 86_400_000).toISOString(), ...change }).then((r) => r.id)

export async function member(store: Store, owner: Actor, name: string, role: Role): Promise<Actor> {
  const who = identity(name)
  const { user } = await store.signIn(who)
  const { token } = await store.invite(owner, who.email, role)
  await store.acceptInvite(user.id, who, token)
  return store.actor(user.id, owner.workspaceId, Date.now() / 1000)
}

export type { Side }
