# Metric archive

MetricArchive owns one serial append/seal operation over MetricFiles' fixed data,
index and root descriptors. Data records hold existing approved MetricWindows;
headers bind scope/data UUID, index offsets count UTF8 bytes, footer binds whole
closed data bytes/hash. Each window is gzipped on its own (data version 2,
contracts/src/history-record) before it is charged, so the prefix holds every appended window. No corpus or index array is retained. Data frames <=1 MiB,
index records <=256B, count<=65536, combined allowance<=256 MiB. Footer room is held
before accepting another record. Collection can only lower the remaining ceiling.
Files use exclusive/no-follow creation, one link, UID/mode 0600 and retained root
identity. Writes/verification reads <=64 KiB, bounded partial-IO call counts. Verify
streamed hash/exact EOF and metadata, sync/close, then named/root rechecks precede
sealed descriptors. No whole-file allocation, detached IO or speculative deletion.
Close fences intake and drains active originals; cleanup failure stays failed.
Only complete metric processing receives sealed history descriptors. Failed
processing closes partial local files and numeric-final reports no retained pair.
completedPrefix() exposes only the last fully written pair, with immutable scope,
IDs, extents and incremental SHA256 copies; no extra IO, corpus or per-window sync.
The checkpoint writer separately syncs the referenced files before committing
a slot. The getter alone provides advisory bytes. Headers
alone expose nothing; an in-flight append retains the prior snapshot. Failure,
external fence, collection, direct finish and close withdraw it. Authenticated
agent/backend history reads validate this prefix through the retained native reader;
sealed readers, lifecycle spool and ACK/result authority remain unchanged.
Contract: docs/system/contracts/results.md. Focused checks:
vitest run engines/k6/test/metric-archive engines/k6/test/attempt.
EndpointCopy (endpoints.ts) adds up every endpoint over all windows, also those a full history leaves out;
its recording is evidence only beside a full history, and is written last (../endpoint-copy.ts) from unused small-file reservations.
