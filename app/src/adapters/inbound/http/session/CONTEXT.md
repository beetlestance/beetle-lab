# Local session adapter

Public entry: createLocalSession and captureLocalExternalOrigin in index.ts.
Contract: docs/system/contracts/storage.md. Programmatic default is paired;
normal executable selects automatic through bootstrap/local-access.
Exact canonical loopback Host/Origin, or one HTTPS origin with network access
(decision 032; history stays loopback), no forwarded trust/CORS; mutations require
CSRF except fixed JSON/custom-header pair/local exchanges. GET never grants access.
HttpOnly/SameSite Strict cookie,8h absolute session,5 exchanges/minute; bounded
headers/cookies/replies. Credentials never enter URLs/localStorage/public metadata.
Manual bootstrap15min/single use; automatic mode refuses pairing and prints no token.
AutomaticSessions owns at most one CAS/write original in private LocalSessionStore.
Unknown outcome fences auth until exact reconciliation; no waiting-write queue.
Restore retains only remaining lifetime; logout durably clears before ACK. Check
open authority in the HTTP continuation after awaits, immediately before replies.
Close fences late publication. No resources/schedulers/listeners/global guard/logs.
Composition passes authorize to every protected route and owns metadata drain.
Decision 035 (disclosure.ts): a Host/Origin refusal names a loopback origin only to a
loopback TCP peer (direct listener) or behind the loopback-published proxy (`0.0.0.0`
ingress); any forwarding header withholds it, none grants it.
Decision 058 (oidc-*.ts): network access is OIDC-only. oidc-access.ts opens it (persisted
sessions, HTTPS); oidc-client.ts wraps openid-client (lazy discovery, PKCE/state/nonce,
optional backchannel with redirect refusal); oidc-login.ts holds pending logins (5 min,
1,024, 10 starts/min global) behind `__Host-beetle_oidc` and same-site return_to;
oidc-owner.ts claims by verified owner email, then admits by issuer+subject; oidc-routes.ts
redirects with fixed reasons. The digest scope (issuer+client) separates its sessions.
Decision 059 (automation-*.ts): one owner-managed token, SHA-256 stored (migration 053), read
on first use. A request with `Authorization` is a token request only: `Bearer` + 43 base64url,
constant-time digest compare, exact Host, matching Origin if sent, no CSRF, cookie never read;
automation-scope.ts allow-lists reads (not session/token views) plus createRun, cancelRun,
compareRuns, createExport, createRunExport; anything else 403. Exchanges refuse a token.
GET/PUT/DELETE installation/automation-token are session-only; PUT returns the plaintext once.
Focused tests: app/src/adapters/inbound/http/session, app/test/local-session, app/test/oidc.
Real browser/proxy/image qualification remains separate from inject/TCP/jsdom.
