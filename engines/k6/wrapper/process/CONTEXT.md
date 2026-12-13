# One-shot native process boundary

Public entry: `createNativeProcess` in `index.ts`; trusted local composition.
Construction snapshots a managed runtime AttemptBudget and fixed installed paths,
transport limits, sink and clock callbacks. `run` returns the same one-shot promise;
no failed/late/unknown invocation is retried. `close` fences future launch. Callback
returns recheck cancellation; issued work is published before reentrant hooks.

Before launch, canonical absolute non-symlink regular files are checked: executable,
<=16-byte empty JSON config, <=64 MiB owned `suite.js`, private output directory,
and absent `beetle-evidence.json`. The immutable image and output root must be trusted.
Launch is detached POSIX, shell:false, fixed argv and three fixed environment keys.
Production target is Linux; Darwin is used only by owned compatibility fixtures.

The admitted absolute wall deadline consumes earlier setup time. A nonextending
local monotonic ceiling and repeated final clock samples fail closed on expiry,
rollback, invalid values or callback errors. Cancellation/stream failure interrupts
delivery independently, sends TERM once, then KILL after the first fixed 5 seconds.
Only the PID from this child's spawn notification authorizes group signals.
Confirmed group absence retires its PID; exit/stdio closure remain separate.
Descendants must stay in the group. Escapes need separate qualification.

Metrics read available bytes up to 64 KiB with one awaited sink and no queue.
The pipe retains its Node high-water buffer; excessive injected buffering fails at
8 MiB. The required trusted sink must project/schema-check raw metric bytes, retain
bounded data and honor its AbortSignal/deadline. Node pipe backpressure does not
bound k6's Go SampleBuffer: native hard RAM containment/OOM qualification is needed.
`metricBytes` counts admitted reads; stderr has one bounded transient parser keeping fixed enums/counters, and
one bounded raw tee (`nativeLog`, <=64 KiB, decision 046) kept out of every other field. EOF/loss/redaction stay distinct.
Transport quota is distinct from persisted output quota; limits make evidence partial.

A trusted caller may send TERM with at most 1.5 s to drain a spawned child.
Complete collection still requires real EOF, numeric child exit and closed stdio.
Run waiting is bounded through termination/drain; unknown observations retain late
spawn cleanup handlers. `quiescent:false` means issued profile/sink/child work is
unconfirmed. Idempotent close awaits that original work and can remain pending for
an uncooperative sink/kernel/unknown child. Late completion never upgrades evidence.
Exit codes/signals do not prove pass/fail/OOM, result seal, reservation release,
restart replay or guard qualification.
Check: `NODE_OPTIONS=--max-old-space-size=1024 node node_modules/vitest/vitest.mjs run engines/k6/test/native-process --maxWorkers=2`.
