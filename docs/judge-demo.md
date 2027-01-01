# Judge replay: access handover without access leakage

**Goal:** show a marketing operations coordinator requesting temporary access, then show that a separate reviewer and closer must independently decide and record evidence. The app never connects to a production Salesforce or Marketo system or revokes real access. Use synthetic names and ticket references only.

| Time | Demonstration | Expected evidence |
|---|---|---|
| 0–15s | Open the live public URL in a fresh browser session. Request the protected list before authentication. | No protected data is returned. Start official SSOJet sign-in. |
| 15–35s | Authenticate the test coordinator. Create a request for a synthetic campaign operator, scoped to the exact test tenant. | Request ID, role, expiry time and immutable event version are visible. Coordinator cannot approve. |
| 35–55s | Authenticate an independent reviewer, approve the same request, then try a stale version. | Approval recorded once; stale write rejected; no state mutation from the rejected request. |
| 55–70s | Authenticate a separate closer. Submit synthetic human-verified closure reference. | Three separated roles, closed request and hash-linked audit evidence. |
| 70–85s | Sign in as another test tenant or let the session expire. | No other tenant records or stale protected details remain visible. |
| 85–95s | Show source, independent tests and deployment receipt. | Exact release and genuine SSOJet integration; no unverified claims or private configuration. |

## Release gate

- Native sandbox application and secure callback configured; exact public HTTPS host and role-specific verified subject mappings.
- Real SSOJet sign-in performed in a fresh browser; no synthetic cookies presented as a real login.
- 13 independent contract tests and browser desktop/mobile tests pass; CI reproduces this on the committed tree, with no tracked secrets or personal data.
- Publish the same single public repo URL and live demo in the sponsor submission and Unstop. Verify both receipts. The official 12-star requirement must come from genuine developer interest, not generated accounts, incentives or exchanges.

The live authentication and hosted release are pending; these are a planned judge replay, not claims of completed runs.
