# Supervisor launch boundary

Public Supervisor/LaunchActor own launch, reconcile, cancel, retirement and reads.
One trusted composition owns the locked Journal, installation, genuine RuntimePlan
and manager. Fresh engine provider (engine-provider port, `BackendPort`) per actor; <=64 actors, coalesced operations, no queue.
Normalized identity collisions reject changed spelling/spec; durable claims survive
manager eviction. Retirement fences old handles and refuses pending originals. Controller-owned
retirement awaits actual cached telemetry closes before removing an actor.

Reservation/Offer/plan binding validates before effects. Create claim precedes
ensureCreated; exact runtime binding and durable clock/cancel reread precede the
sole start claim. Only fresh grants dispatch. Replay inspects, never restarts.
Cancel fences synchronously; signals wait for create/start resolution. Delayed
callbacks cannot revive grants. Journal uncertainty permanently closes grants.

Durable first cancel/high-water and monotonic ceilings bound timeout and grace.
Timeout=admittedAt+budget; five-second grace never resets across cancel/recovery.
Clock-integrity faults fence dispatch and may kill after durable cancellation.
Unknown stays charged, but a reporting engine unknown for 90 s (token life plus 30 s) closes `runtime_lost` and is sent a kill; exit codes/OOM do not establish test outcome or release.

One evidence owner retains four first lifecycle facts, one exact issued resource
append and one coalesced latest summary. Unknown append replays frozen intent.
Lifecycle has priority; exit follows final drained summary. Pending facts block
settlement. Completed requires known local create/start; recovery cannot infer it.

Composition ticks every 100 ms, including after failures. Backend calls cap 30 s and
launch consumes remaining execution time. Resource/live telemetry share two
original slots. Resource cadence is 1 s reads/5 s publication; live reads cap 5 s.
Installed bootstrap requires resource capability and drains before Journal close.
readLiveMetrics uses an existing actor only, never creates or launches. Policy approves once
after Offer/reservation validation; rejection is advisory. Close/retire keep mailbox originals;
cancel fences replies; own exit ends mailbox IO, serving the last verified frame as `final` until close (decision 048). Once the engine says the load ended, live
answers are marked `loadEnded` and a missing fresh frame is replaced by the last verified one.

Tests: vitest run agent/test/supervisor; live reader: agent/test/live-metrics.

readLiveHistory also requires existing running ownership and an approved mailbox
prefix. Its native read shares sampling admission through actual quiescence/close;
failed close retains the slot and blocks retirement. Cancel hints abort immediately
without holding the stop lane; scope/state are rechecked after the read. Output
path/UID come from the immutable plan. This method grants no publication authority.
