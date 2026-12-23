# Private output transfer port

createOutputSourceReader implements the private service boundary for source envelopes
and declared artifact chunks; agent bootstrap (`bootstrap/runtime.ts`) wires it to HTTP.
It consumes Journal-owned source/closure and the collection file owner's range
entrypoint. It never runs engines, creates closure, publishes application results,
deletes source files or refunds retention. HTTP retains its own original credits.
Two processwide service originals are reserved before foreign capture. Fresh bounded
request budgets never release issued Journal/range work on abort or expiry. The exact
range owner retains result/quiesced/cached-close custody before service settlement.
Public replies require the current physical Journal, source and complete closure
receipt; no private root/runtime/checkpoint escapes. Chunk selection rejects ambiguous
or differently spelled IDs and serializes only checked owned <=65536-byte ranges.
`bundle.ts` serves several such ranges as one gzip stream after checking every entry against
the manifest. Each range takes its own producer lease, because a lease holds four originals.
The compressed reply (<=4259840 bytes) is held until the last range is read.
An absent source followed by a released/rejected snapshot is re-read once after
that terminal fact before unavailable is allowed. Existing-source and pending
paths add no query; source/closure proofs and request budget fences still apply.

A range that fails `damaged` is `source_damaged` on the wire, apart from `source_unavailable`, which a later
call may not repeat.

Contract: docs/system/contracts/outputs-collection.md. Public value validation lives in
@beetle/contracts/output-source; root/checkpoint/runtime remain agent-private.
