# Trusted k6 image entrypoint

main.ts is the reporter, PID 1 of the engine image: it registers with the agent, spawns core-main.ts as
uid/gid 1000 and relays (see ../link/CONTEXT.md). core-main.ts owns one staged attempt, fixed roots/schema/version,
signals and bounded notification output, reading inputs from a pipe and writing files and frames to another.
profile reads only the versioned baked image live marker; absent disables advisory publication,
exact 1 enables, other values reject. Suite/Offer/config fields cannot select it or mutate the runtime environment.
Exit 77: the inputs or the suite did not make a script, so k6 never ran.
export-main.ts is the offline export engine and keeps its staged mounts (network none, so no callback).
Tests: engines/k6/test/bootstrap/profile.test.ts; native proof remains separate.
