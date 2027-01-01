// Hosts such as Vercel look for the word express in this file to know what it is.
import 'express'
import { newSessionKey, readAuthConfig } from './auth/config.js'
import { organisationAdminCheck } from './auth/organisation.js'
import { tolerantFetch } from './auth/token-endpoint.js'
import { embeddedDatabase, serverDatabase } from './db/database.js'
import { Store } from './db/store.js'
import { createApp } from './http/app.js'

const auth = readAuthConfig(process.env)
if (auth.ready) globalThis.fetch = tolerantFetch(auth.config.domain, globalThis.fetch)
else console.warn(`Sign-in is not set up yet:\n  ${auth.problems.join('\n  ')}\nThe README explains each setting.`)

const url = process.env.DATABASE_URL
if (!url && process.env.NODE_ENV === 'production') {
  throw new Error('DATABASE_URL is not set. In production the records have to live in Postgres, not inside the app.')
}
const db = url ? await serverDatabase(url) : await embeddedDatabase(process.env.DATA_DIR ?? './data')
const store = new Store(db)
if (auth.ready && !auth.config.sessionSecrets.length) auth.config.sessionSecrets.push(await store.serverKey('session', newSessionKey))
const port = Number(process.env.PORT ?? 3000)
const server = createApp({ store, auth, isOrganisationAdmin: organisationAdminCheck(process.env) }).listen(port, () => {
  console.log(`Access Relay is running on ${auth.ready ? auth.config.appBaseUrl : `http://localhost:${port}`} (port ${port}, ${url ? 'Postgres' : 'built-in database'})`)
})

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    server.close(() => void db.close().then(() => process.exit(0)))
    setTimeout(() => process.exit(1), 10_000).unref()
  })
}
