# Bounded browser primitives

responseBody owns a finite response stream (default <=1 MiB, <=4096 fragments),
with explicit history/API, 64 MiB export and 32 MiB artifact-preview profiles.
optional exact length, and actual cancellation/closed/lock cleanup before return.
Live metrics cap 64 KiB; target artifacts retain their exact descriptor length.
series-buffer owns the separate bounded rendering buffer for historical samples.
verified-artifact owns finite same-origin UUID artifact reads, exact metadata/body/
SHA256 checks and a 5 s whole fetch/body/hash/decode lifetime. One module-level owner
admits two whole originals across report kinds; fetch/body wires serialize through
read-gate within their original 5 s budget. Ignored abort,
body cancellation/closed, lock release and digest work retain credits until settled.
Policy is fixed by composition, never a response or engine filename. No retries.
use-artifact-report owns session/selection display leases and an independent 5 s
watchdog; timeout clears display/aborts without refunding reader credits. Manual
retry only. It fences same-render owner changes and late completions, with no cache.
Neither body nor series-buffer fetches, retries or owns sessions.
