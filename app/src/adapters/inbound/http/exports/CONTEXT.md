# Public standalone exports

Entry registerExportRoutes. Session-authorized JSON intake/list/detail/cancel and
profile discovery and exact-revision latest job reads; schema-v2 operations own DTOs. Scope and revision path/body
agreement precede storage. createRunExport reads the path run through the run reader. Creating a job does not run a performance test.

script.ts registers getRevisionScript with its own one-request transfer owner and a
bounded in-memory copy of the published file. Content requires a ready scoped native publication. Shared attachment transport
owns bounded streaming, digest verification, abort and original settlement.
Close drains HTTP originals before the shared native owner can release its lease.

Checks: app/test/exports/http.test.ts.
