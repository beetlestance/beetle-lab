# `kubernetes` provider qualification

Everything here is free: [kind](https://kind.sigs.k8s.io/) runs a real Kubernetes cluster inside Docker. Nothing is
installed globally; `qualify.sh` downloads pinned, checksum-checked `kind` and `kubectl` binaries into a scratch
folder and removes them again.

## Run it

Needs Docker (a Linux host is best: it has cgroup v2 and real PodSecurity; Docker Desktop works), `curl`, about
8 GiB of memory and 10 GiB of disk, and a free port (default 14567).

```sh
tools/qualification/kubernetes/qualify.sh            # up, cases, down (about 10 minutes with a warm Docker build cache, longer cold)
WORKERS=2 CNI=calico STORE=1 tools/qualification/kubernetes/qualify.sh   # also a lost node, the policy, inputs from S3
KEEP=1 tools/qualification/kubernetes/qualify.sh     # leave it running afterwards, then: ID=<printed id> .../qualify.sh down
```

Every object is named after a random `ID` (override with `ID=`, `PORT=`, `WORK=`). The script builds Lab's images from
the checkout under task-owned names, creates the kind cluster `beetle-qual-<ID>`, loads the engine image into it,
applies [`manifests.yaml`](manifests.yaml) (namespace with PodSecurity labels, ServiceAccount, Role, RoleBinding),
installs Lab with Compose as `beetle-k8sq-<ID>` with `BEETLE_ENGINE_PROVIDER=kubernetes`, and runs the cases through
the public API with [`drive.ts`](drive.ts) (a Node 24 script run in a `node:24-alpine` container). The agent logs in to
the cluster as the `beetle-agent` ServiceAccount, so the Role is proven enough. Cleanup removes the Compose project and
volume, the cluster, the target container, the images and the scratch folder.

| Case | Does | Expects |
| ---- | ---- | ------- |
| Finished run | a 20 s suite | `finished`, outcome `passed`; the Job completes |
| Cancel | cancel a 130 s suite after 15 s | `cancelled`; the Job and pod are gone |
| Out of memory | 400 virtual users in a 96 MiB budget | `errored` / `memory_limit` (pod `OOMKilled`) |
| Pod force-deleted | `kubectl delete pod --grace-period=0 --force` mid-run | `errored` / `runtime_lost` |
| Pod deleted | `kubectl delete pod` (default grace) mid-run | `errored` / `runtime_lost` |
| Unknown status | remove the agent's RoleBinding for 100 s mid-run, then restore it | `errored` / `runtime_lost` (the 90 s unknown rule) |
| Agent restarted | restart the agent container mid-run | `finished` / `passed`: the engine is reattached |
| Data and export | a run that reads an uploaded CSV file, then a script export | `passed`; the export (on Docker) is `ready` |
| Policy (`CNI=calico`) | a labelled probe pod; with `STORE=1`, a data run with the store disallowed | only the target answers; `runtime_lost` |
| Node lost (`WORKERS`) | `docker stop` the worker node that holds the engine pod | `errored` / `runtime_lost` within about two minutes |
| Reaped | wait after the cases | no Job or pod left (retirement deletes them by label) |

The script exits non-zero if a case does not match. It checks PodSecurity admission for free: the namespace enforces
`baseline`, so a pod the provider built wrongly would be refused and no case would pass.

## How the pieces connect

- **The callback is private.** The agent container joins the kind Docker network with a fixed address
  (`BEETLE_ENGINE_CALLBACK_HOST` is that address), so engine pods reach it as an ordinary private peer. In a real cluster
  run the agent as a Deployment with a Service and set `BEETLE_ENGINE_CALLBACK_HOST` to the Service's DNS name; there is
  no public callback.
- **Why `baseline` and not `restricted`.** The reporter starts as root with `SETUID` and `SETGID` and runs k6 as uid 1000
  so k6 cannot read the run's token. `restricted` refuses root and added capabilities, so every engine pod would be
  refused. The namespace enforces `baseline` and warns and audits at `restricted`. See
  [installation](../../../docs/system/contracts/installation.md#the-kubernetes-provider).

## k3d, k3s or another cluster

The provider needs only a namespace, the Role in `manifests.yaml`, an image the cluster can pull, and a route from pods
to the agent's callback port and from the agent to the API server.

1. `kubectl apply -f tools/qualification/kubernetes/manifests.yaml` (on k3s, PodSecurity is on by default from 1.25).
2. Make the engine image pullable: a registry the nodes reach, or `k3d image import` / `k3s ctr images import` for a
   local image. Set `BEETLE_K8S_IMAGE` to that reference and `BEETLE_K8S_IMAGE_PULL_POLICY` if needed.
3. Write a kubeconfig whose user is the `beetle-agent` ServiceAccount (`kubectl -n beetle-engines create token
   beetle-agent --duration=24h`), mount it into the agent container, and set `BEETLE_K8S_KUBECONFIG` to its path.
   When the agent itself runs in the cluster, leave `BEETLE_K8S_KUBECONFIG` unset and bind the Role to the agent's own
   ServiceAccount instead.
4. Set `BEETLE_ENGINE_CALLBACK_HOST` to an address engine pods reach (a Service name, or the agent host's private
   address on a single-node k3s VPS) and make sure port 4313 is open to the pod network.
5. Install with `BEETLE_ENGINE_PROVIDER=kubernetes` and `BEETLE_K8S_NAMESPACE=beetle-engines`, then run the cases above
   by hand (`drive.ts` takes `login`, `setup <targetUrl>`, `start <ok|long|oom|data>`, `wait <runId>`, `cancel <runId>`).

`.github/workflows/k8s-qualification.yml` runs `qualify.sh` on a GitHub runner on demand (`workflow_dispatch` only; it is
not a required check).
