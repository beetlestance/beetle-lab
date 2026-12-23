# Native file custody

Public entrypoint: `index.ts`; shared app-local physical primitives only.
`Custody` retains every opened file/directory descriptor through original close.
`Directories` pins private canonical sibling roots and checks named/open ancestry.
One check looks each path up once; an open directory is proved by the status of its name,
because a held descriptor keeps its inode from being reused. Checks still bracket every open,
read, write and flush.
Locations take trusted, previously validated path components and a final name.
`PhysicalFile` checks private ownership, inode identity, links and full SHA256;
reads allocate at most `FILE_CHUNK_BYTES` (65536) bytes.
Native failures remain original errors; fixed physical failures use
`FileCustodyError`. Callers map them to their own service error vocabulary.
Cancellation stops subsequent work; failed close retains the handle in its owner.
The caller retains that owner and controls job settlement/admission/lifecycle.
No input metadata, publication policy or output store lives here.
`stalls.ts` is the process stall monitor (decision 042): `watchedPort` times
each native operation of a job against its owner's bound; `/healthz` reports one past it
as `storage_stalled`, and new work is refused meanwhile (`bootstrap/storage-admission.ts`).
It logs once per stall and never cancels or retries.
Focused verification: input native tests in `app/test/files/inputs` and
`app/test/files/custody-extraction.test.ts`.
