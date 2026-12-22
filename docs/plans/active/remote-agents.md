# Remote agents (roadmap R7)

One backend owns the installation's data and drives many agents, as Jenkins or Woodpecker
do. Running several backends is not planned. Decision
[078](../../decisions.md#078-remote-agents-dial-out-to-the-one-backend) records what this
changes in earlier decisions.

## Design

**Who connects to whom.** A remote agent dials out to the backend; the remote host needs no
inbound port. It keeps a few authenticated TLS connections parked. When the backend has a
request, it takes one and speaks the existing private runner HTTP on it, so the protocol,
the journal, event custody, output collection and settlement are unchanged. The bundled
agent keeps today's backend-to-agent HTTP on the private Compose network.

**Trust.**

- The backend serves agents on a separate TLS 1.3 listener that is off by default. It has no
  plaintext mode. Its certificate is generated on first use and kept in the data root, or
  supplied by the operator.
- An Owner or Admin creates a join token: single use, one hour by default, stored only as a
  digest. It carries the installation ID and the SHA-256 of the listener's public key, so the
  agent verifies the backend before it sends anything.
- The agent generates an Ed25519 key pair. Every connection signs a fresh server nonce
  together with the TLS channel's exporter value, so a signature cannot be replayed or
  relayed. The agent replaces its own key every 30 days.
- Revocation is immediate: every connection of the agent is closed and later ones refused.
- The agent's own HTTP listener binds loopback only.

**Identity and ownership.** An agent is bound at enrolment to its journal authority. A run
is assigned to one agent when the backend claims it (`execution_records.journal_authority`,
immutable since migration 006). Every later request about that run goes only to that agent,
so a vanished agent cannot cause a second execution.

**One catalogue.** Every agent runs the installation's engine catalogue, read from the
bundled agent's configuration and handed to a remote agent by its setup. The engine image
IDs must therefore be the same on every host (same release, same pull or `docker load`).
A host also uses the backend's `BEETLE_HOME` and `BEETLE_INSTANCE`, so staging paths and the
target network name in that catalogue hold everywhere.

**Scheduling.** Agents have labels. A workspace or a suite may require one label; the
suite's wins. Each queued run goes to the least loaded agent that is connected, not
draining, has the label and fits it. Budgets (slots, CPU, memory, isolation and the
organisation cap) are counted per agent; "never two runs against one target" stays
installation-wide. Standalone exports and live pool requests stay on the bundled agent.

**Offline rules.**

- A queued run waits, with the reason "no matching agent" when none can take it. It can be
  cancelled at once.
- A delivered run stays with its agent. The agent enforces its timeout and limits; an engine
  that loses its agent ends itself (decision 075). The outcome is recorded when the agent
  reconnects: the result if it has one, else `runtime_lost`.
- There is no automatic give-up: a late result must not contradict a recorded outcome. To
  close an agent's runs without waiting, revoke it; they become `errored` / `runtime_lost`.

**Files.** Results already travel to the backend over the runner protocol. Published inputs
must be in the external S3 store (decision 044): join tokens are refused without one.

**Version skew.** Upgrade the backend first, then each agent (drain, pull, rerun setup). The
link protocol carries a version and a mismatch is refused. An agent whose engine pins differ
from the backend's is shown as not ready and gets no runs.

**UI and permissions.** Settings → Agents lists status, version, capacity, labels and running
runs; adds, drains and revokes. Managing agents needs Owner or Admin and is audited.

**Single host.** With `BEETLE_AGENT_LINK_PORT` unset nothing listens and nothing changes.

## Choices the owner may change

| Choice                                                            | Alternative                               |
| ----------------------------------------------------------------- | ----------------------------------------- |
| Remote agents need the S3 store                                   | Backend serves inputs over the agent link |
| Revocation is the only way to give up on an offline agent's run   | A time limit that discards late results   |
| Organisation cap counts per agent                                 | One cap across all agents                 |
| Signed sessions, no client certificates                           | Backend issues client certificates (mTLS) |
| Exports run only on the bundled agent                             | Schedule exports like runs                |
| A host uses the backend's `BEETLE_HOME` and `BEETLE_INSTANCE`     | Rewrite paths and names per agent         |
| Engines already started on a revoked host end at their own limits | Cancel them before closing the link       |

## Not included

Several backends, agent autoscaling, per-agent engine catalogues, and remote agents that run
the `kubernetes`, `ecs` or `task-runner` providers.
