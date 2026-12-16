# Cleanup ACK SQL guard
Public entry index.ts: bootstrap registration and fixed synchronous authorized INSERT.
Guard flag `cleanup_ack` (guard-state/) marks the window; `admitCleanupAck` checks the row first.
Private WeakMap holds one detached <=4096-byte permit for the SQLite callback only.
Metadata owner must derive actual C4d request and validate the actual cleaned reply.
Nondeterministic SQL callback denies without exact permit; finally clears on all exits.
No HTTP authentication, native IO proof, refund authority or public permit setter.
