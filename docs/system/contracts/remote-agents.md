# Remote agents

Decision [078](../../decisions.md#078-remote-agents-dial-out-to-the-one-backend). Who owns what
between one backend and many agents. The runner requests themselves are the
[execution protocol](execution-protocol.md), unchanged.

## The link

| Fact                | Rule                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Listener            | `BEETLE_AGENT_LINK_PORT` unset: none. TLS 1.3 only. `BEETLE_AGENT_LINK_URL` is the `host:port` agents dial; `..._TLS_CERT_FILE` and `..._TLS_KEY_FILE` replace the generated certificate.                                                                                                                    |
| Join token          | `blja_<installation>.<SPKI pin>.<secret>`; single use; one hour; only its SHA-256 is stored.                                                                                                                                                                                                                 |
| Frames              | One JSON line each way before HTTP; `LINK_VERSION` must match; 5 s handshake.                                                                                                                                                                                                                                |
| Connections         | Counted from TCP accept to close. Unproven: 128 in all, 16 from one address, 10 s to prove; a full share closes its oldest one. Admitted: 1024, which unproven ones cannot use. One waiting join connection per token: a newer one closes the older. Every last message is flushed and the socket destroyed. |
| Session             | The agent signs the server nonce and the TLS exporter value with its Ed25519 key.                                                                                                                                                                                                                            |
| After the handshake | The backend speaks HTTP to the agent's loopback listener through the connection. The backend keeps a parked connection 60 s, the agent 90 s; at most 8 parked.                                                                                                                                               |
| Refusals            | `version`, `revoked`, or a plain refusal. A revoked agent stops trying.                                                                                                                                                                                                                                      |
| Rotation            | Every 30 days; the new key replaces the old one only after the backend accepts it.                                                                                                                                                                                                                           |

## Ownership and scheduling

- A run belongs to the journal authority its claim wrote. Every attempt, event, output, deletion and
  release request is routed by it; nothing about a run is ever sent to another agent.
- Candidates for a queued run: connected, not draining, not revoked, carrying every required label:
  the workspace's and the suite's. A suite narrows the choice and cannot leave the workspace's. The
  least loaded by CPU share wins; the bundled agent on a tie.
- No candidate: the run stays queued, `no_matching_agent` or the candidate's own reason.
- A remote agent's capacity is what it reports, within its host's policy, and it holds 16 runs at
  most: the ones charged, or the ones with output reserved and not finalized, whichever is more. The
  installation's pool setting and the live pool controls apply to the bundled agent only.
- Draining: no new runs; current ones finish. Draining the bundled agent also holds exports.

## Failure

| What happens                              | Result                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agent process killed or host gone mid-run | The run stays `active` until the agent returns, then closes from its journal (`runtime_lost`, `artifact_incomplete` or the result).                    |
| Agent never returns                       | Revoke it: its unfinished runs close `errored` / `runtime_lost`.                                                                                       |
| Backend restarts                          | Agents reconnect with a backoff of at most 30 s.                                                                                                       |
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
and its S3 key reads every workspace's inputs. Only enrol hosts you trust.

A revoked agent's unfinished runs keep their reservation rows. A claim is checked against what was really
stored for them, not against what they reserved.

## Setup of a host

`compose.agent.yml` setup enrols once, checks the Docker host and writes the agent configuration from
the backend's catalogue. It refuses a host whose `BEETLE_HOME`, `BEETLE_INSTANCE` or engine image IDs
differ, naming what to set. Running it again after an update rewrites the configuration and keeps the
identity. Upgrade the backend first, then drain and update each agent.

## Code

`contracts/src/agent-link/`, `app/src/adapters/inbound/agent-link/`,
`app/src/bootstrap/remote-agents/`, `app/src/adapters/outbound/runner/router.ts`,
`app/src/adapters/outbound/sqlite/dispatch-placement.ts`, `agent/src/link/`, `tools/install/remote/`.
