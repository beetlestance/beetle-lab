# Retention rule evaluation

Pure bounded newest-first windows, at most 100 physical facts. Carries exact checked
completed count/logical debt prefix; unknown completed bytes disables storage-based
selection beyond that point. Protected completed rows still consume count/bytes.
Manual policy selects none; age uses immutable request time and never selects active
work. Rule precedence age/count/storage only chooses the reported reason; rules union.
No scope/settings lookup, persistence, eligibility grant, native work or quota credit.
The metadata owner must capture facts, freeze selection and revalidate before Begin.

Snapshot/progress capture is a strict immutable format, not stored selection authority.
Canonical body<=32768, progress<=256,100 progress row allowances512 each;8192 header/
replay allowance gives117760<=131072 reserved logical bytes. Codecs require canonical
UTC timestamps, scope-bound policy source, checked prefix/membership/counts and fixed
progress error codes. Storage allocation and epoch guards (migration 025,
`adapters/outbound/sqlite/retention-*`) and public routes (`adapters/inbound/http/retention`)
are built outside this module.
`retentionSnapshotFits` shares the 8 kept pages between organisations (dec. 100); the store asks it on each reservation.
