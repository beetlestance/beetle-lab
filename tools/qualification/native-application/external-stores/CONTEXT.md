# External store qualification

Release profile `external-s3` (decision 044, plan S5): `s3.ts` takes the staged bundle and an
output, `BEETLE_VERSITYGW` (the pinned versitygw v1.12.0 binary), `BEETLE_UPGRADE_FROM_COMPOSE`
(the floor release's `docker-compose.yml`), and `BEETLE_BOUND_SOURCE_RELEASE` with
`BEETLE_BOUND_SOURCE_DIR` (GitHub's latest published release, the version and a folder with its
`docker-compose.yml` and `compose.stores.yml`). Linux amd64 only. A missing binary or file fails; it
never skips. `.github/workflows/qualify-external-s3.yml` runs it after every release build.

`server.ts` owns versitygw as a host process on a task-owned port and data directory (posix
backend), so a case can SIGKILL it and start it again over the same data; the bucket is created
with the adapter's signed client. Containers reach it as `s3.qualification` through
`host-gateway`. `stack.ts` runs the source `docker-compose.yml` with `compose.stores.yml`, the
synthetic target and that host entry, in two variants: `s3` passes `BEETLE_S3_*` and the server's
credentials to Compose, `local` passes none. The harness drops its own `BEETLE_S3_*` and `AWS_*`.

`fresh.ts`: a fresh S3 install, run and downloads; SIGKILL right after a run is admitted, the
stall seen in `storeStatus` and `/healthz`, a new run refused 503 `storage_unavailable`, then
recovery with the delayed publication; a backend start with the store down (only the backend: a
fresh `up` would wait for a healthy backend before the frontend); a retention delete whose
objects leave the bucket. `moves.ts`: the floor release installed locally from its own file, a
run, `setup upgrade` and `activate` with the overlay listed, a run, then `setup store move
artefacts --to external` and `--to local`, every artefact downloaded and hashed after each.
`source-stack.ts` serves a published release's own files (with its overlay and store settings).
`bound-upgrade.ts`, shared with external-postgres: the source release bound to the store by its own
setup, a run; `bound-upgrade-rollback`: `setup upgrade` with the store settings, `rollback`, the
source started again; `bound-upgrade`: prepare again, `activate`, the candidate. After each: the
same installation, every artefact read, the binding unchanged, a new run. `source-release.ts`
(pure) fails, inside the first case, a source that cannot bind the store (S3 from 2.3.0,
PostgreSQL from 3.0.0) or is newer than the candidate. `bound.ts` (prefix `bound`): the binding is
the marker object's SHA-256; the bucket holds the runs' artefacts; `storeStatus` on the candidate.

Bytes are checked against the public length and SHA-256; objects are counted in the posix data
directory. `values.ts` (pure) decides the verdict and projects `external-s3-public.json`: case
names, status, seconds and closed facts. Failure text stays in `failure-private.txt` and the job
log; each installation writes `failure-evidence.json` and container logs before teardown.
Not covered: AWS S3 or any other server, arm64, an upgrade from a bound release older than the
latest published one.
