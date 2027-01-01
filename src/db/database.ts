import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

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

// The compiled file sits in dist/src/db, and the schema stays in src/db.
const schema = () => readFileSync(new URL('../../../src/db/schema.sql', import.meta.url), 'utf8')

/** Runs in this process. `dir` keeps the data on disk; without it the data is gone on exit. */
export async function embeddedDatabase(dir?: string): Promise<Database> {
  const lite = await PGlite.create(dir ? { dataDir: dir } : {})
  await lite.exec(schema())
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
  const setup = await pool.connect()
  try {
    // Two servers starting together must not run the schema at the same time.
    await setup.query('SELECT pg_advisory_lock(727001)')
    await setup.query(schema())
  } finally {
    await setup.query('SELECT pg_advisory_unlock(727001)').catch(() => {})
    setup.release()
  }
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
