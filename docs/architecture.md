# Architecture

One Node.js process serves the pages and the API. Postgres holds all state. The session is a sealed cookie, so any number of copies can run side by side.

```
browser ──► Express
              ├─ @ssojet/express   sign-in, callback, sign-out, sealed session
              ├─ guards            session still valid, same site, JSON only, rate limit
              ├─ routes            read the input, name the workspace
              ├─ store             one transaction per request, scoped to one workspace
              │    └─ domain       may this step happen? (no I/O, no clock of its own)
              └─ Postgres          row-level security, append-only record
```

| Folder | Job |
| --- | --- |
| `src/domain` | The rules: lifecycle, record, input checks. Pure functions. |
| `src/db` | Schema, the two database adapters, and the store. |
| `src/auth` | SSOJet settings and claims. |
| `src/http` | Routes, guards, headers, CSV. |
| `public` | The pages, as ES modules with no build step. |
| `demo` | The practice sign-in. Only `npm run demo` and the tests use it. |

## The lifecycle

```
requested ─► approved ─► active ─► returned ─► closed
    │            │          │          ▲          ▲
    │            │          └► recalled ┘         │
    ▼            ▼          (either side)         │
 declined / withdrawn                             │
              active, recalled and returned can all be closed by the client
```

- Only the client can close a handover, because only the client can look in the system.
- While it is active, the client can move the end date. That needs a fresh sign-in when the access is high risk.
- The client never has to wait for the agency. Closing without a hand-back is allowed, and the track shows it.
- A request whose end date has passed can only be stopped. Live access past its end date can always be closed, since that is when it matters most.

## Two scopes for the database

Requests for a workspace run as the role `access_relay_app`, which owns no tables, with the workspace in a transaction-local setting. Row-level security policies compare each row with it. A query that forgets its `WHERE` still returns one company's rows.

The `system` scope skips this. It is used where the work is not about one company: recording a sign-in, looking up membership, creating a workspace, redeeming an invite or a code, linking an organisation, the signing key, and remembering repeated requests.

## Concurrency

- Each step locks the handover row and compares its `revision` with the one the person was looking at. The loser of a race gets `409 stale` and sees the latest version.
- A recall for one person or one client locks all of their open handovers in one transaction. It happens completely or not at all.
- Writes carry an `Idempotency-Key`. A repeat returns the first answer. If the server stops halfway or the answer cannot be saved, a repeat is told to check the board instead of acting twice.

## The record

Each event stores the SHA-256 of its own content together with the previous event's hash. Triggers refuse updates, deletes and truncation. A downloaded file is signed as a whole with the server's Ed25519 key, so an added field breaks it too, and the public half is at `/evidence-key`. Files with sample data say so.

Someone with full control of the database server could still replace everything, including the key. Files that were already downloaded would then no longer match, which is why both companies can keep their own copy.

## The token endpoint

`@ssojet/express` sends the client ID in the `Authorization` header and again in the form body. [RFC 6749, section 2.3](https://www.rfc-editor.org/rfc/rfc6749#section-2.3) allows one method per request, and a server may answer `invalid_client`. `src/auth/token-endpoint.ts` repeats exactly that refused request once, without the second copy. It touches nothing else.
