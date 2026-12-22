# Kubernetes engine provider (decision 061, plan EP4)
provider.ts is the `kubernetes` provider behind the engine-provider port; it takes the same RuntimePlan as `docker`
and makes one Job of it in one namespace. request.ts builds the Job and refuses, before any API call, a plan a pod
cannot express (staged mounts, binds, no network, privileged, a capability beyond SETUID and SETGID, bad
environment); the pod carries CPU and memory requests equal to limits, the engine container's environment and
command, labels (`beetle.dev/installation|attempt|generation|run`), `backoffLimit: 0`, `ttlSecondsAfterFinished`, a
10 s termination grace and a short root init container that gives the three scratch folders (emptyDir) to uid 1000
as the image's own volumes are. Security context: root with only SETUID and SETGID (the reporter drops k6 to uid
1000 so it cannot read the token), seccomp RuntimeDefault, no privilege escalation, read-only root; the namespace
therefore enforces PodSecurity `baseline`, not `restricted` (tools/qualification/kubernetes/manifests.yaml).
observe.ts maps a pod to an EngineStatus: a terminated engine container reads `exited` with its exit and `OOMKilled`
as the OOM flag; a pod the platform ended (eviction, node loss, a DisruptionTarget condition, a deletion Lab did not
ask for) or that never started (an image that cannot be pulled, a Job with no pod for 2 minutes) reads the reporter's
lost exit 75, so the run closes `runtime_lost`. tasks.ts lists a run's pods by label (oldest first: a replacement
pod is never the engine) and the Job by name. api.ts is plain `node:https` against the Kubernetes REST API, one
attempt per call; access.ts reads in-cluster config or a kubeconfig (token, tokenFile or client certificate; TLS
verification cannot be turned off). The engine status `id` is `runtimeIdOf(runtime name)`; the Job name is the first
55 characters of the runtime name. Stop deletes the Job with Foreground propagation (SIGTERM, SIGKILL after the pod's
grace); kill also deletes each pod with no grace. A Job whose pod vanished is suspended so no replacement starts.
`reap` and `reapRetired` delete Jobs by name or by installation and attempt label. No resource samples and no per-run
PID cap. Never contact a real cluster from here in tooling: tools/qualification/kubernetes/ runs a throwaway kind one.
