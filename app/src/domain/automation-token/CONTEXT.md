# Automation token value

Public entry: captureStoredAutomationToken/captureAutomationTokenRecord in index.ts (decision 059).
Port: app/src/ports/automation-token.ts; owner docs/system/contracts/storage.md.
Closed value: the token's SHA-256 digest (base64url, 43 characters, never the token) and
the canonical UTC creation time. Version 0 has no row; a deleted token keeps its row with
no value. Safe monotonic record versions; record bound 512 bytes.
No authorization, clock, SQL, transport, logging or side effects.
Focused tests: app/test/automation-token/.
