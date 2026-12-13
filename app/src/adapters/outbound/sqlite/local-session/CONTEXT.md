# Private local browser session

Owner: installation-only LocalSessions, reached through Metadata.localSessions.
Contract: docs/system/contracts/storage.md automatic profile; migration 014, and 048
(stores only the cookie's SHA-256 digest; a stored plaintext cookie was hashed in place).
One exclusive metadata worker owns one row. No public query/resource exposes it.
CAS expectedVersion writes one next version; exact one-step replay returns that
same snapshot. Changed/stale originals conflict. Logout writes null, not a refund.
Credentials and replies<=2 KiB, stored session<=1 KiB; no unbounded maps/history.
Capture request before SQL and reply at worker/caller seams. Reject accessor and
malformed/negative-zero versions before serialization normalizes values.
No HTTP, clocks, randomness, logs, filesystem or automatic retries here.
Tests: app/test/local-session/{worker,application}.test.ts.
