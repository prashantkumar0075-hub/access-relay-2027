import { newSessionKey } from '../src/auth/config.js'
import { embeddedDatabase } from '../src/db/database.js'
import { Store } from '../src/db/store.js'
import { createApp } from '../src/http/app.js'
import { PRACTICE_DOMAIN, practiceAdmin, startPracticeProvider } from './practice-provider.js'

/** Runs the unchanged app against the practice provider, with an empty in-memory database. */
const port = Number(process.env.PORT ?? 3000)
const appBaseUrl = `http://localhost:${port}`
const client = { id: 'practice-app', secret: newSessionKey() }
const provider = await startPracticeProvider({ ...client, redirectUri: `${appBaseUrl}/auth/callback` }, port + 1)
globalThis.fetch = provider.fetch(globalThis.fetch)

const store = new Store(await embeddedDatabase())
createApp({
  store,
  practice: true,
  isOrganisationAdmin: practiceAdmin,
  auth: { ready: true, config: { domain: PRACTICE_DOMAIN, clientId: client.id, clientSecret: client.secret, appBaseUrl, sessionSecrets: [newSessionKey()] } },
}).listen(port, () => {
  console.log(`Practice mode: open ${appBaseUrl}\nSign-in here is a stand-in for SSOJet. Nothing is saved when you stop it.`)
})
