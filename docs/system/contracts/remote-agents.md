# Remote agents

Decisions [078](../../decisions.md#078-remote-agents-dial-out-to-the-one-backend),
[102](../../decisions.md#102-agents-may-dial-the-web-address) and
[103](../../decisions.md#103-a-remote-agent-is-polled-over-one-connection). Who owns what
between one backend and many agents. The runner requests themselves are the
[execution protocol](execution-protocol.md), unchanged.

## The link

| Fact                | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listener            | `BEETLE_AGENT_LINK_URL` is the address agents dial, `host:port` or `http(s)://host[:port]/agent`, and `BEETLE_AGENT_LINK_PORT` the agent port. A `host:port` with the port set: the port only. A web address: `/agent` on the public HTTP server, and the port as well when it is set. Otherwise no link. TLS 1.3 only. `..._TLS_CERT_FILE` and `..._TLS_KEY_FILE` replace the generated certificate.                                                                                                                                                                                                                                                                                     |
| Join token          | `blja_<installation>.<SPKI pin>.<secret>`; single use; one hour; only its SHA-256 is stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Web address         | One path for all agents; the key names the agent. A WebSocket carries the same TLS bytes in binary messages without compression, so a proxy sees only ciphertext. A sender splits what is over 64 KiB; either end refuses a message over 256 KiB. The outer certificate of an `https://` address is not checked: the pin is the only trust anchor. Only a WebSocket upgrade of `/agent` is taken; one with an `Origin` header is refused, and every other request is ordinary HTTP. With the link not on the web address no upgrade is taken. A source is `X-Beetle-Client` behind the bundled proxy, else the peer. Opening takes at most 10 s for the agent and 5 s for the TLS inside. |
| Frames              | One JSON line each way before HTTP; `LINK_VERSION` must match; 5 s handshake.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Connections         | Counted from TCP accept (or the WebSocket upgrade) to close, both ways in together. Unproven: 192 in all, 128 from one source, 10 s to prove; a full share closes its oldest one. An upgraded one may send 32 KiB, in at most 256 reads, before it has proved itself, and is then dropped at once. On the web address 256 connections may be waiting to finish their first request. Admitted: 1024, which unproven ones cannot use. One waiting join connection per token: a newer one closes the older. An agent dials two at a time. Every last message is flushed and the socket destroyed.                                                                                            |
| Session             | The agent signs the server nonce and the TLS exporter value with its Ed25519 key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| After the handshake | The backend speaks HTTP to the agent's loopback listener through the connection. The backend keeps a parked connection 45 to 60 s, the agent 90 s; at most 8 parked. An agent stays online for 2 s after its last one ages out. Capability and attempt-snapshot reads share one connection, kept four to six minutes ([decision 103](../../decisions.md#103-a-remote-agent-is-polled-over-one-connection)); every other request takes its own.                                                                                                                                                                                                                                            |
| Refusals            | `version`, `revoked`, or a plain refusal. A revoked agent stops trying.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Rotation            | Every 30 days; the new key replaces the old one only after the backend accepts it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Ownership and scheduling

- A run belongs to the journal authority its claim wrote. Every attempt, event, output, deletion and
  release request is routed by it; nothing about a run is ever sent to another agent.
- A run carries the choice it was started with (`runs.run_on_json`, decision 083): none, any, a label or one agent. A
  retry keeps it.
- Candidates for a queued run: connected, not draining, not revoked, and allowed by
  `domain/runs/agent-choice.ts`, the one rule used at creation, sizing and claim. A shared agent must carry the
  workspace's label and match the choice (no choice: the suite's label). A personal agent (`agents.owner_user_id`) is
  allowed only when the run names it, the person who started the run is its owner and may still run in the workspace,
  and the workspace has not turned personal agents off (`personal_agents_off`); no label applies to it. The least loaded
  by CPU share wins; the bundled agent on a tie.
- The same-target rule is installation-wide, except that a target that certainly is the agent's own machine
  (`isOwnMachine` in `application/run-comparison/target-reach.ts`: loopback, `localhost`, Docker's host names) is
  counted per agent. `.local` and dotless names stay installation-wide, though `compareRuns` warns about them.
- Places: 64 shared agents (the bundled one included) and, apart from them, 32 personal agents, 3 for one person.
  Adding, changing, revoking and converting an agent, and the workspace's personal-agent setting, are audited.
- No candidate: the run stays queued, `no_matching_agent` or the candidate's own reason.
- A remote agent's capacity is what it reports, within its host's policy, and it holds 16 runs at
  most: the ones charged, or the ones with output reserved and not finalized, whichever is more. The
  installation's pool setting and the live pool controls apply to the bundled agent only.
- Each report also stores the most one run can hold on that agent (the smaller of its pool and per-run
  ceiling; migration 067), so an offline agent still counts. Admission caps a size Beetle picks to the
  one such agent, among those not revoked and allowed for the run, that keeps most of it,
  preferring agents not draining. A requested CPU or memory, and a retry's budget, that none of them
  holds is `invalid_value` with `largestRun`. With none known, sizing is unchanged.
- A queued run that no matching agent taking runs can hold reports `agents_too_small` with `agentSize`;
  it is never cancelled for it. Both figures are unnamed: members learn no other agent's capacity.
- Draining: no new runs; current ones finish. Draining the bundled agent also holds exports.

## Where a run ran

The claim writes `execution_records.host_json` (metadata migration 066): agent id, kind and name, and the daemon host's
CPU, memory, architecture, operating system and Docker version from the capacity sample the claim used (the last three
from `CapacityObservation.platform`; never the daemon's name). It is not updated. Null, for every earlier claim, reads as
not recorded. The backend takes a platform text only when it is at most 64 characters of the agent's own
fixed set, and records nothing for one that is not. `getRunAgent` answers from it, else from the journal's agent; `compareRuns` (`agent`) and the history
list's contexts answer from it alone.

`compareRuns` adds facts and warnings, never a verdict: `agent_not_recorded`; `different_agent`; `agent_host_changed`
(same agent, a fact both recorded differs); `different_run_size` (CPU or memory budget); and with a different agent,
`machine_local_target` or `private_network_target` from `environment.targetReach`, read from the saved address without
resolving it (`application/run-comparison/target-reach.ts`). A baseline with no record is replaced, for the agent and
target warnings only, by the first run that has one. The same-target dispatch rule counts such a local name per
agent, so two agents on one computer are a documented limit.

## Inputs

A remote agent has neither the backend's disk nor its S3 store. Before the offer, the backend brings the run's
published inputs over the link, from whichever of the two the installation uses:

| Request                                                          | Rule                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /runner/v1/attempts/{attemptId}/inputs`                    | `{inputs: [{id, sha256, bytes}]}` in the offer's order. Pins the files to the run and answers `{missing: [{at, offset}], busy}`: position, and the bytes of it already there; `busy` while the agent is still taking a piece, of this run or another. |
| `PUT /runner/v1/attempts/{attemptId}/inputs/{position}/{offset}` | The next piece of one file as `application/octet-stream`: 512 KiB at most (413 over it), within 10 s, one at a time. What arrived of a cut piece is kept. The file gets its name only when size and SHA-256 match.                                    |

Either answers 429 when the disk is full or the missing files would not leave the free space the engine output guard
needs, and 503 while the agent is closing or has another piece in hand.

- Four agents are sent files at once. One agent's turn starts no new piece after 5 s; the next turn asks again what
  is missing, so a slow link, a cut one or a restart of either side goes on where it stopped.
- After a cut piece, a 503 or a `busy` list the backend leaves the run alone for 1, 2, 4, then 8 s, until a piece arrives
  whole. Nothing is logged: on a link that takes longer than 10 s for a piece (under about 52 KB/s) this is the normal
  course.
- The backend reads a file from its store once and keeps it in memory while it is being sent: four files at most, each
  dropped 30 s after its last use.
- An input the backend cannot read (deleted, damaged) does not hold the run: it is offered without it and fails while
  it is prepared, as on a single host. A store that cannot be reached holds the run back, retried
  after 1 s to 60 s. The log line's code is `input_store_unavailable`, or `agent_disk_full` for a 429 to either request.
- A pin goes when its run is past `preparing`, or after an hour when the run was never offered. A file goes when no pin
  names it and a day has passed since it came, or at once when space is short.
- Only an agent with `BEETLE_AGENT_LINK_FILE` has these routes; the bundled agent reads the backend's folder or store.

## Secrets

Both the bundled and a remote agent take an attempt's stored secrets
([decision 088](../../decisions.md#088-secrets-of-an-environment)):

`PUT /runner/v1/attempts/{attemptId}/secrets` with `{secrets: [{name, value}], missing: [name]}` answers `{}`. At most
64 names; the request is held in memory only and no reply or error repeats it.

- The backend sends it after the inputs and before the offer, never for a cancelled run. While the attempt is still
  `offered` it asks `GET …/secrets`, answered `{held}`, and sends again only when the agent no longer holds them, after
  a restart, or one was replaced or deleted. No value is decrypted otherwise.
- 400, 404, 409, 413 and 422 are final only as the agent's own protocol error; a proxy's page with the same status is
  retried, like a transport failure or a 503. When final, the backend logs `secrets_refused` and
  names every secret `missing`, which fails the run at setup. If that is refused too, the attempt is offered all the
  same, or cancelled when already `offered`.
- The agent defers admission (`staging_unavailable`) until every `lab` reference of the offer has a value or is named
  `missing`; a missing one fails preparation. It holds 64 attempts at most.
- An agent reports the engine capability `stored-secrets` when its engines run on its own Docker daemon. The backend
  offers a run with such a secret to no other (`secrets_unsupported`).
- The staged files are removed once the attempt holds no capacity.

## Failure

| What happens                              | Result                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agent process killed or host gone mid-run | The run stays `active` until the agent returns, then closes from its journal (`runtime_lost`, `artifact_incomplete` or the result).                    |
| Agent never returns                       | Revoke it: its unfinished runs close `errored` / `runtime_lost`.                                                                                       |
| Backend restarts                          | Agents reconnect with a jittered backoff of at most 30 s.                                                                                              |
| Revocation                                | Connections close at once. Custody rows stay; no count of held work includes them. Releases and deletions of the agent's copies finish as written off. |

## What an agent cannot do to others

An enrolled agent is trusted with the runs placed on it, and with no more than that:

- A bad reply or bad evidence holds back that attempt (retried after 1 s, doubling to 60 s), an
  unreachable or slow agent holds back its own items. Only the metadata store or the local files
  failing stops a backend loop. The log line is `agent_item_refused`.
- One delivery call and one publication per agent at a time. A publication asks its agent for 60 s at
  a stretch, keeps its progress and, under 1 MiB in that time, backs off.
- A source that declares more bytes than the run reserved is refused.
- Evidence the store refuses (an event past the published end, a second result that differs, a value over its
  bound) is that attempt's refusal too. Only the store's own failure ends the metadata worker.
- Revoking the agent closes a run that such refusals keep from finishing, including one whose output was already
  adopted: it is the one terminal run without an output receipt.

It can still attract runs that require no label, from every workspace, by overstating its capacity,
and it sees the inputs of every run it is given. It holds no store key. Only enrol hosts you trust.

A revoked agent's unfinished runs keep their reservation rows. A claim is checked against what was really
stored for them, not against what they reserved.

## Setup of a host

`compose.agent.yml` setup enrols once, stores `BEETLE_BACKEND` again on every run (so an agent changes address
without joining again; the key and pin stay), checks the Docker host and writes the agent configuration from
the backend's catalogue. It refuses a host whose `BEETLE_HOME`, `BEETLE_INSTANCE`, Docker default runtime or
[engine images](#the-same-release-on-another-host) differ, naming what to set. Running it again after an update rewrites the configuration and keeps the
identity. Images the host does not hold are [downloaded first](installation.md#missing-images), before
the join token is used, because the backend closes an unproven connection after 10 s. An engine image removed later makes
that host's runs wait ([engines](engines.md#manifest)). Upgrade the backend first, then drain and update each agent.

## The same release on another host

An image ID depends on the host: it is the platform's configuration with Docker's classic image store and the
multi-architecture index with the containerd store. So one release has several IDs, and the backend's is one of them.

| Step         | Rule                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The identity | The engine image ID on the backend's host (the pin) names the image in the catalogue, offers, admission, journals, results, comparison and exports, whichever host ran it.                                                                                                                             |
| The proof    | The digests of an image's content: its ID and the ones in Docker's `RepoDigests`, which Docker checked when it pulled or pushed it. Two images that share one are the same release. A name, a tag or a version number is never enough.                                                                 |
| The backend  | The bundled agent reports them for each pin (`engines[].releaseDigests` in capabilities) and the backend adds them to the catalogue it sends to setup. It ignores the field from a remote agent.                                                                                                       |
| Setup        | Finds the local image that shares a digest with each pin and writes `localImages` (pin to local ID) in the agent's `agent.json`, only for IDs that differ.                                                                                                                                             |
| The agent    | `PinnedImages` (`agent/src/backends/docker/`) swaps the two at the Docker socket: image lookups, container creation and container inspection. Everything above it, a container found again after a restart included, sees the pin. Containers are created by local ID, so a moved tag changes nothing. |

- An agent set up for another release still carries that release's pins. The backend compares them with its own in every
  capabilities frame, so such an agent is `not_ready` and gets no run until its setup has run again.
- Setup refuses, before it uses the join token, images that share no digest with the backend's. It says which release the
  backend runs when that differs, and to try again when the backend's own agent has not reported its images since the
  backend started.
- Images built from source have no registry digest. Both hosts then need them from one registry, or the same processor and
  image store and `docker save` with `docker load`. The bundled agent reads an image's digests when it starts, so restart it
  after a push.
- An update keeps the earlier entries of `localImages`, so a container left over from the earlier release is still found
  and settled.
- After a host changes its image store its images have new IDs, so `docker compose -f compose.agent.yml up -d` has to
  run setup again.
- This tells an honest host which image to run. It cannot prove what a hostile host ran: only enrol hosts you trust.
- Both architectures hold the same k6 version, built from one source, and the same image environment. The processor
  still affects how much load a host can make, so compare runs from like hosts.

## Code

`contracts/src/agent-link/`, `app/src/adapters/inbound/agent-link/`, `web/container/nginx.conf`,
`app/src/bootstrap/remote-agents/`, `app/src/adapters/outbound/runner/router.ts`,
`app/src/adapters/outbound/runner/input-supply.ts`, `agent/src/received-inputs/`,
`app/src/adapters/outbound/sqlite/dispatch-placement.ts`, `agent/src/link/`, `tools/install/remote/`.
