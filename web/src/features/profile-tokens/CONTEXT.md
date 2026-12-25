# Profile tokens

Profile / My tokens at `/profile/tokens` (decision 077, replacing decision 059's one installation
token). Public entry: MyTokens in index.tsx, lazy-loaded by app/App.tsx and linked from the signed-in
account name in the shell. Each person creates tokens (name, expiry in days, default 90, max 365, and the permissions of
decision 081 in PermissionFields.tsx, default Read and Run tests; what the role cannot use is focusable, disabled
and explained; both lists show each token's permissions),
sees them with prefix, created, expires, last used and status, and revokes them (confirm first).
Connections made by browser
sign-in (decision 082) are rows of the same lists, marked and revoked like tokens.
The plaintext `blt_…` token comes back once in createAccessToken: it is held in component state,
shown as the `Authorization: Bearer …` header line with copy and a curl example that reads a header
file, and dropped by Hide or by leaving the screen. Never stored, put in an address or logged.
The Owner and installation Admins also get "All tokens" (listAllTokens, owner column) with Revoke; the migrated
installation token is listed there with no expiry. A refused change shows the API message.
