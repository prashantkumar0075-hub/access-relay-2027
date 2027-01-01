import { createHash } from 'node:crypto'
import pg from 'pg'
import { SCHEMA } from './schema.js'

export type Row = Record<string, unknown>
export interface Query {
  <T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>
}

/**
 * `system` is for work that has to look across companies: finding a person's
 * workspaces at sign-in, or redeeming a code. Everything else names a workspace
 * and runs under row-level security.
 */
export type Scope = 'system' | { workspaceId: string }

export interface Database {
  transaction<T>(scope: Scope, work: (q: Query) => Promise<T>): Promise<T>
  close(): Promise<void>
}

async function enter(q: Query, scope: Scope): Promise<void> {
  if (scope === 'system') return
  await q(`SELECT set_config('app.workspace', $1, true)`, [scope.workspaceId])
  await q('SET LOCAL ROLE access_relay_app')
}

/** Runs in this process. `dir` keeps the data on disk; without it the data is gone on exit. */
export async function embeddedDatabase(dir?: string): Promise<Database> {
  const { PGlite } = await import('@electric-sql/pglite')
  const lite = await PGlite.create(dir ? { dataDir: dir } : {})
  await lite.exec(SCHEMA)
  return {
    transaction: (scope, work) =>
      lite.transaction(async (tx) => {
        const q: Query = async <T extends Row>(sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows
        await enter(q, scope)
        return work(q)
      }) as Promise<Awaited<ReturnType<typeof work>>>,
    close: () => lite.close(),
  }
}

export async function serverDatabase(url: string): Promise<Database> {
  const pool = new pg.Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 })
  pool.on('error', (e) => console.error('Lost an idle database connection:', e.message))
  await prepare(pool)
  return {
    async transaction(scope, work) {
      const client = await pool.connect()
      let failure: Error | undefined
      try {
        await client.query('BEGIN')
        const q: Query = async <T extends Row>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows
        await enter(q, scope)
        const result = await work(q)
        await client.query('COMMIT')
        return result
      } catch (e) {
        await client.query('ROLLBACK').catch((broken: Error) => (failure = broken))
        throw e
      } finally {
        client.release(failure)
      }
    },
    close: () => pool.end(),
  }
}

/** Brings the tables up to date. A server that finds its own version already there changes nothing. */
async function prepare(pool: pg.Pool): Promise<void> {
  const version = createHash('sha256').update(SCHEMA).digest('hex')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Two servers starting together must not do this at the same time.
    await client.query('SELECT pg_advisory_xact_lock(727001)')
    const { rows } = await client.query<{ known: string | null }>(`SELECT to_regclass('server_key') AS known`)
    const current = rows[0]?.known ? (await client.query<{ value: string }>(`SELECT value FROM server_key WHERE name = 'schema'`)).rows[0]?.value : undefined
    if (current !== version) {
      await client.query(SCHEMA)
      await client.query(`INSERT INTO server_key (name, value) VALUES ('schema', $1) ON CONFLICT (name) DO UPDATE SET value = excluded.value`, [version])
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}
