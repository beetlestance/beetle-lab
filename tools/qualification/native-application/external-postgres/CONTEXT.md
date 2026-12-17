# External PostgreSQL qualification

Release profile `external-postgres` (plan P7): `postgres.ts` takes the staged bundle and an
output, and `BEETLE_BOUND_SOURCE_RELEASE` with `BEETLE_BOUND_SOURCE_DIR` (GitHub's latest published
release, as for external-s3). Linux amd64 only. `.github/workflows/qualify-external-postgres.yml` runs it after every
release build, report only (`release.yml` does not make delivery wait for it) until it has
passed there.

`database.ts` owns one PostgreSQL container from the image `ci.yml` pins, published on a free
port of every interface, so setup and the backend reach it as `postgres.qualification` through
`host-gateway`, and a case can `docker kill` and `docker start` it over the same data. The
password is random per profile and travels only in `BEETLE_DATABASE_URL` (`sslmode=disable`).
`stack.ts` runs the source `docker-compose.yml` with `compose.stores.yml` in two variants:
`postgres` passes the chosen database's URL, `local` none. The harness drops its own
`BEETLE_DATABASE_*` and `PG*`.

`cases.ts`: a fresh install on PostgreSQL (marker row, a run, downloads, the run a row); the
database killed right after a run is admitted, then started again: the installation must answer,
the admitted run reach a terminal state (recorded, any of finished, cancelled, errored) and a new
run pass, with the backend's health during the outage and its restarts recorded (the backend
may fail-stop again after the database returns: `restart.ts` waits for a healthy backend whose
restart count holds 5 s, retries 502/503/transport/timeout reads and signs in again on 401, all
within the case's existing deadlines; the new run is created once, never retried); `setup store
move metadata --to local` and every artefact read from SQLite; `--to external` into a second
empty database, every artefact read, a new run, and every run a row there. Then `bound.ts` runs
`../external-stores/bound-upgrade.ts` on a second installation, installed by the source release on
its own database `beetle_bound` (a source before 3.0.0, the first that binds PostgreSQL, fails
these cases): the binding is the installation the bound schema's marker row names, and the bound
schema must hold one `runs` row per run. After the rollback that schema is still the default one;
after activation it is `beetle_<operation>`, the upgrade's copy, whose marker names that operation,
and the source schema keeps its rows without the new run. The verdict and the public projection
are the external stores' (`../external-stores/values.ts`) with this profile's cases.

Not covered: the password and CA files (the URL carries the password), TLS, the upgrade's forced
health failure and its crash points (`tools/install/test/upgrade-postgres.test.ts`), arm64.

`metadata.ts` serves `repeated-memory-postgres` (../bounded-load/CONTEXT.md): one database bound from setup
on, and the backend's custody and copy-release rows read through `psql` in the shapes the SQLite readers return.
