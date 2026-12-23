# Profile tokens

Profile / My tokens at `/profile/tokens` (decision 077, replacing decision 059's one installation
token). Public entry: MyTokens in index.tsx, lazy-loaded by app/App.tsx and linked from the signed-in
account name in the shell. Each person creates tokens (name, expiry in days, default 90, max 365, and the Can manage
checkbox of decision 079, off by default with a warning; both lists show which tokens have it),
sees them with prefix, created, expires, last used and status, and revokes them (confirm first).
The plaintext `blt_…` token comes back once in createAccessToken: it is held in component state,
shown as the `Authorization: Bearer …` header line with copy and a curl example that reads a header
file, and dropped by Hide or by leaving the screen. Never stored, put in an address or logged.
Owners and Admins also get "All tokens" (listAllTokens, owner column) with Revoke; the migrated
installation token is listed there with no expiry. A refused change shows the API message.
