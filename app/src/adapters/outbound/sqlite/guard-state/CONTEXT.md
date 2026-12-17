# Guard frame flags

Public entrypoint: `index.ts`. `GuardState` is the one transaction-local flag per guard
(`retention`, `settlement`, `cleanup_ack`, `stopped_history`, `source_stopped_history`)
that a trigger may read without calling back into Node. Fixed synchronous executors
raise it, step it through their phases (`reserve:snapshot`, `purge:runs`, `insert`) and
clear it in `finally`; a raised guard refuses nesting. Flags are short `[a-z_:]` tokens.

SQLite: `guardState(db)` is an in-process per-connection map; the `*_active()` and
row-comparison callbacks read it. PostgreSQL (P5): `PostgresConnection.guardState` runs
`set_config('beetle.<guard>', flag, true)`, read by plpgsql as `current_setting('beetle.<guard>', true)`.

Row key (P5): `raise`/`step` may also name the row the frame writes, as the IDs that key it
(run, attempt, deletion, digest, scope). `guardRowKey` joins 1–8 stored identifiers with U+001F;
Postgres sets it as `beetle.<guard>_row`, which a trigger compares with `guardRowIs` (`concat_ws(chr(31), …)`).
A step without a row keeps the key. It replaces SQLite's row-comparison callbacks on Postgres
([baseline](../../postgres/baseline/CONTEXT.md) lists the compared columns).

The flag never carries prepared values. Each executor checks the exact row it is
about to write with `expectAdmitted` (or `expectChecked` for a CHECK constraint),
which throws what SQLite throws for that trigger: `ERR_SQLITE_ERROR`, errcode 1811
(275 for CHECK), the trigger's message, so `safeCode` maps both to `conflict`.
The SQLite triggers and their callbacks stay as defence in depth.

Tests: `app/test/storage/guard-checks/` (each side alone, per guard family).
