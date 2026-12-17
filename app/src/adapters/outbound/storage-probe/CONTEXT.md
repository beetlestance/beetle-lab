# Backend storage probe

Public entry: probeDataRoot(dataRoot, probe?) and fileCommitProbe in index.ts (decision 059).
Times up to 30 durable commits (16 KiB write + fdatasync, libuv pool; never the event loop)
within 4 s in a private `.storage-probe-XXXXXX` directory under the backend data root,
removed afterwards; the report is the shared domain/storage-probe one (decision 042).
Never refuses: any failure reports nothing. One probe at a time and the reply deadline
belong to the HTTP owner (inbound/http/installation-status/storage-check.ts).
Focused tests: app/test/storage-check/.
