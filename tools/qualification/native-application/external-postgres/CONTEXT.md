# External PostgreSQL qualification

Release profile `external-postgres` (plan P7): `postgres.ts` takes the staged bundle and an
output. Linux amd64 only. `.github/workflows/qualify-external-postgres.yml` runs it after every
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
run pass, with the backend's health during the outage and its restarts recorded; `setup store
move metadata --to local` and every artefact read from SQLite; `--to external` into a second
empty database, every artefact read, a new run, and every run a row there. The verdict and the
public projection are the external stores' (`../external-stores/values.ts`) with this profile's
cases.

Not covered: the password and CA files (the URL carries the password), TLS, an upgrade (the
first PostgreSQL release is fresh-install only; the upgrade and its forced health failure are
covered by `tools/install/test/upgrade-postgres.test.ts`), arm64.

`metadata.ts` serves `repeated-memory-postgres` (../bounded-load/CONTEXT.md): one database bound from setup
on, and the backend's custody and copy-release rows read through `psql` in the shapes the SQLite readers return.
