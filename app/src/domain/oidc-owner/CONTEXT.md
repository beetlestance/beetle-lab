# OIDC owner value

Public entry: captureOidcOwner/captureOidcOwnerRecord in index.ts (decision 058).
Port: app/src/ports/oidc-owner.ts; owner docs/system/contracts/storage.md.
Closed value: issuer (ASCII ≤1024), subject (ASCII ≤255), the configured owner email the claim
was made for, the provider's last email and name (display only, nullable) and the
canonical UTC claim time. Version 0 has no owner; an owner is never removed.
No authorization, clock, SQL, transport, logging or side effects.
Focused tests: app/test/oidc-owner/.
