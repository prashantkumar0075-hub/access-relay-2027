# Access Relay

**The project ended. Who can still log in?**

Agencies, consultants and contractors need to get into their clients' systems: Salesforce, Marketo, ad accounts. Getting in is easy to ask for. Getting out again is nobody's job. The agency knows who left. The client knows what it switched on. Neither sees both, so logins stay open for months.

Access Relay puts both companies on one record. Access is passed like a baton: the agency asks, the client approves and switches it on, the agency hands it back, and only the client can confirm that the login is really gone. Until then it stays on both boards.

![The client's board: who can log in right now, and what should have ended](docs/screens/board.png)

**[Open the live app](https://access-relay-gamma.vercel.app)**, sign in with any email address, and keep **Start with sample data** ticked.

## Try it in one minute, without any account

You need [Node.js](https://nodejs.org) 22.9 or newer.

```sh
git clone https://github.com/prashantkumar0075-hub/access-relay-2027.git
cd access-relay-2027
npm install
npm run demo
```

Open http://localhost:3000, sign in as anyone on the list, and keep **Start with sample data** ticked. You get a made-up partner company, five handovers, and a button that plays the partner's turn, so you can walk through every step alone.

`npm run demo` swaps SSOJet for a small practice sign-in on your own computer, and a yellow bar says so. Everything else is the real app, including the SSOJet SDK.

## Run it with SSOJet

**1.** Create a project in the [SSOJet portal](https://portal.ssojet.com), then an application of the type **Traditional Web**.

**2.** In the application, add `http://localhost:3000/auth/callback` as an allowed callback URL. Copy its domain, client ID and client secret.

**3.** Fill in the settings:

```sh
cp .env.example .env
```

**4.** Start it with `npm start` and open http://localhost:3000. If a setting is missing or unsafe, the page names it.

The data is kept in `./data` by a built-in Postgres, so there is no database to install. A hosted copy uses a real one in `DATABASE_URL`. Import the repository in Vercel ([`vercel.json`](vercel.json) is ready), run the [Dockerfile](Dockerfile), or `npm run build` and then `node dist/src/server.js`.

## Try both sides with two people

1. Sign in and create a company without sample data. Under **Companies**, make a code.
2. In a private window, sign in with another address, create the client company, and enter the code.
3. As the agency, add a person, then **Ask for access**. It appears on the client's board.
4. Approve it as the client and mark it as switched on.
5. As the agency, open **People** and press **They are leaving**. The login is recalled at every client at once.
6. As the client, confirm the removal and download the signed file.

## How SSOJet is used

Sign-in is the official [`@ssojet/express`](https://www.npmjs.com/package/@ssojet/express) SDK. Access Relay adds no passwords of its own.

| What | How | Where |
| --- | --- | --- |
| Sign-in | SSOJet's hosted page, authorization code with PKCE. The app reads only verified ID-token claims. | [`src/http/app.ts`](src/http/app.ts) |
| Going straight to your company's sign-in | The work email is passed as `login_hint`, and `connection` and `organization` links work too. | [`welcome.js`](public/js/views/welcome.js) |
| Joining by company | An owner links the workspace to their SSOJet organisation. Colleagues who then sign in through it (`tenant_id` claim) join by themselves, with the least access. | [`src/db/store.ts`](src/db/store.ts) |
| Who may link an organisation | Asked from SSOJet's Management API with `isTenantAdmin`, not read from the token, so an intern cannot claim the whole company. | [`src/auth/organisation.ts`](src/auth/organisation.ts) |
| A fresh sign-in for high-risk approvals | The client signs in once more (`prompt=login`), which counts for 15 minutes. SSOJet's token has no `auth_time`, so the server ties its own request to the token through the nonce, and believes `auth_time` first if it ever appears. | [`src/auth/fresh.ts`](src/auth/fresh.ts) |
| Blocked users lose access | Every API call goes through `getAccessToken`. Someone blocked in SSOJet fails the next renewal and is signed out here. An SSOJet outage is told apart from that and signs nobody out. | [`src/http/app.ts`](src/http/app.ts) |
| Sign-out | `POST` only, so another site cannot sign you out with a link. | [`src/http/app.ts`](src/http/app.ts) |
| Key rotation | The server makes its own session key. You can set your own instead, and several can be active, so changing one signs nobody out. | [`src/auth/config.ts`](src/auth/config.ts) |
| Invites | A colleague needs the secret link and has to sign in with the invited address. An address that SSOJet marks as unverified is refused. | [`src/db/store.ts`](src/db/store.ts) |

Joining by company is optional. It needs `tenant_id` and `tenant_name` in the application's ID-token template, and a machine-to-machine application for the two `SSOJET_MANAGEMENT_` settings. Without them, colleagues join by invite.

## What keeps it honest

- **Two companies, two people.** Someone who belongs to both cannot ask for access and then approve it. They can only ever stop or recall it.
- **The client has the last word on risk.** Admin rights, exports and billing always count as high risk, and the client can mark anything else.
- **The lifecycle is a table.** [`handover.ts`](src/domain/handover.ts) lists every step, who may take it and from where. Nothing else can happen.
- **Companies are kept apart by the database.** Postgres row-level security limits each request to one company, on top of the checks in code. A test reads every table without a filter and finds only its own rows.
- **The record is append-only.** Each line seals the one before it, and database triggers refuse edits and deletes. `npm run verify-evidence -- file.json key.pem` checks a downloaded file with no network, using the server's public key from `/evidence-key`.
- **Retries are safe.** A double click or a lost connection acts once. Two people pressing at the same moment get one result and one clear message.
- **No credentials, ever.** The app does not store logins to client systems, and refuses notes that look like a pasted password.

More in [docs/architecture.md](docs/architecture.md).

## Tests

```sh
npm test
```

They cover the lifecycle, the record, tenant isolation, races, and full sign-in journeys over HTTP through the real SSOJet SDK. CI runs them on the built-in database and on Postgres 16 with an ordinary, non-superuser role.

## Limits

- Access Relay records handovers. It does not log in to Salesforce or Marketo, so the client still removes the user there and then confirms it.
- The signed file shows what was recorded here and that nothing was changed since. It cannot prove what happened inside another system.
- Invites are links you send yourself. The app sends no email.
- How quickly a block in SSOJet reaches the app depends on the lifetime of the access token.
- Rate limits are kept in memory, so each server counts for itself.

## Built with

Node.js, TypeScript, Express, Postgres (or [PGlite](https://pglite.dev) on your own computer) and plain browser JavaScript with no framework. The typeface is [Schibsted Grotesk](public/fonts/OFL.txt). Built with help from AI coding assistants for the SSOJet Hackathon in India 2027.

[MIT](LICENSE)
