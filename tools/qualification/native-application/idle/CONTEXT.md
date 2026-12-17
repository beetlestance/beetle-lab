# Native idle-sensor admission qualification

run.ts BUNDLE NEW_ABSOLUTE_OUTPUT [CONTEXT]. Qualified source archive only; the
`conformance` case `idle-busy-host`. One `preferIdle` run on a host kept busy:
it must wait with the agent (`dispatching`, `agent_admission`, public reason
`host_busy`, the agent's `runtime_busy`; no sensor is required, so `idle_unknown`
cannot occur) while agent `/healthz` reads `sensors.idle: false`, for four
consecutive polls with no engine container and no target request. The burner then
stops and the run must start within 60 s and finish passed with exactly 40 requests.
Settlement waits up to 120 s from the start (`finished` deadline; its poll cap is
derived from it): the fixture alone needs at least 40 s (45 s maximum) plus engine
start and finalisation, more than the 60 s / 180-poll default allows.

Load: burner.ts runs one container from the already loaded agent image (the image
the synthetic target uses), so nothing is pulled or built. It spins worker threads
on half the daemon's CPUs, at least one (at least 50% busy against the sensor's
25%, leaving the rest to the control plane and the agent's own sampling). Bounds:
`--pull never`, no network, read-only, user 1000, no capabilities,
`no-new-privileges`, `--cpus` = workers, 64 MiB memory without swap, 64 PIDs, and
a 180 s self-exit if the harness dies. It carries the installation's
`dev.beetle.qualification` label: the harness removes it before the quiet phase
and again in teardown, and normal and independent cleanup (`Docker.cleanup`)
remove any leftover. A harness process load would not reach Docker Desktop's VM.

Not shown: the three-sample count itself (the public API exposes no sample count;
agent unit tests cover `IdleTracker` and admission tests cover `runtime_busy`);
idle reached on the quiet host is noted (`idleSeenBeforeStart`), not required, as
the admitted run itself makes the host busy. A runner whose baseline stays at or
above 25% of its CPUs fails the 60 s admission bound. Thermal is not exercised.
Failures keep only a fixed idle source location and phase. Evidence private.
