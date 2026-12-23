# Recordings (decision 084)

Public entry `index.ts`: the recordings a run can make (two profiles and a heap snapshot), which
targets are the agent's own machine (own-machine.ts), their artifact kinds, file names,
size limits and sampling values, and the `recordings` report file. Engine, backend and browser
read the same limits: admission adds `recordingBytes` to a run's output limit and the engine
reserves the same amount. No I/O.
