# Private session value

Public entry: captureStoredSession/captureSessionRecord in index.ts.
Port: app/src/ports/local-session.ts; owner docs/system/contracts/storage.md.
Closed JSON snapshots: the cookie's SHA-256 digest (never the cookie) and the CSRF
token, both 43-character base64url and distinct,
canonical UTC and exactly8h absolute lifetime; safe monotonic record versions.
No authorization, clock, SQL, transport, logging or side effects.
Bound record 2 KiB/session 1 KiB. SQLite and HTTP session owner consume this boundary.
Focused tests: app/test/local-session/worker.test.ts and HTTP/session/automatic.test.ts.
