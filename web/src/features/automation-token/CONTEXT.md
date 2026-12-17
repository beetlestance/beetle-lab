# Automation token

Penpot "Settings / Installation / Automation" (decision 059). Public entry: AutomationToken in
index.tsx, rendered by ../settings for `?view=automation` (installation level only).
Reads getAutomationToken on each visit and forgets it on leaving. Create (PUT) shows the
`Authorization: Bearer …` header line once, with copy and a curl example that reads a
header file; Hide or leaving the screen drops it. Replace and Delete ask first because
every script using the current token stops. A refused change shows the API message and
reads the status again. No token in localStorage, URLs or logs.
Check: vitest run web/src/features/automation-token.
