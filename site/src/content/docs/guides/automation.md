---
title: Automate from CI
description: Start runs, wait for an outcome and fail the build from a pipeline with curl and a personal access token.
sidebar:
  order: 2
---

Pipelines, scripts and AI agents call the same HTTP API as the UI. They sign in with a
**personal access token** (or, with [OpenID Connect sign-in](/guides/sign-in-oidc/), a service
account's token from your identity provider) and need nothing but `curl`.

## Create the token

Open **Profile › My tokens** and select **Create token**. Give it a name and an expiry (90 days
by default, 365 at most). The app shows the token once, as a header line. Save that line in a
file only you can read. This asks for the token itself (the part starting `blt_`) without
showing it, so it stays out of your shell history:

```sh
(
  umask 077
  printf 'Token: '; stty -echo; read -r token; stty echo; echo
  printf 'Authorization: Bearer %s\n' "$token" > ~/.beetle-lab-token
)
```

- Each user has their own tokens; revoke one at any time. Only a signed-in browser session can
  create or revoke tokens: a token cannot mint or read tokens.
- A token can do at most what its owner can do now: if the owner is a Viewer in a workspace, the
  token cannot start runs there, and if the owner is disabled the token stops working. The Owner
  and installation admins see and revoke every token under **Settings › Users**.
- The installation keeps only the token's SHA-256 digest, never the token, and never
  writes it to a log. Store it in your CI's secret store, not in a repository.
- It works the same on a loopback installation and on one with OpenID Connect sign-in. The token
  of earlier releases was kept and now belongs to the Owner; it has no expiry until you replace it.

## What the token may do

A request with an `Authorization: Bearer` header is checked as a token request only. It
never falls back to a browser cookie and needs no CSRF header.

### Permissions

You choose a token's permissions when you create it. They cannot be changed later: create a new
token instead. **Read and run tests** are ticked to start with, and both token lists show what each
token has. A permission your own role cannot use is shown, but cannot be ticked.

| Permission          | What the token may do                                                                                                                                                   | API name   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **Read**            | Always on. Read what its owner reads: organisations, workspaces, suites, revisions, inputs, runs, results, events, artefacts, exports, their settings, and compare runs | `read`     |
| **Run tests**       | Start and cancel runs, and ask for an export                                                                                                                            | `run`      |
| **Edit suites**     | Create and rename workspaces; create and edit suites and revisions; upload inputs; choose the agents a workspace or suite requires                                      | `edit`     |
| **Change settings** | Read and change installation settings, change organisation and workspace settings, and change the CPU and memory pool                                                   | `settings` |
| **Manage agents**   | List, add, change, pause and revoke agents                                                                                                                              | `agents`   |

A call needs both: the permission on the token, and a role that allows it at the time of the call.
A Viewer's or Executor's token with **Edit suites** changes nothing, and **Change settings** of an organisation's
Admin reaches that organisation only.

Tick **Edit suites**, **Change settings** or **Manage agents** only for a script or agent that
needs it, with a short expiry. A change of settings includes the retention policy; no token can
apply retention, delete runs or change how long audit entries are kept. Adding an agent answers with that agent's join token: send the
reply to a file only you can read, not to a log or a chat.

Over the API, `createAccessToken` takes `permissions`, a list of the API names. Without it a token
gets Read and Run tests. `canManage: true` from an older script still works and adds Edit suites
and Change settings; send one or the other, not both. `getAccessMe` returns `tokenPermissions`.

Tokens made before there were permissions keep what they had: every token has Run tests, one with the old
**Can manage** also has Edit suites and Change settings, and none may manage agents.

### What no token may do

Whatever its owner's role: manage users, roles, workspace access, service accounts or sign-in
settings; create, list or revoke tokens; read the audit list; upgrade or run the storage check;
preview or apply retention; delete or retire organisations, workspaces or runs. Creating and
renaming organisations, folders, pins, notes, run retry, and renaming or deleting inputs also stay
in the app. A provider's service account may read and run tests, nothing more.

No personal token runs a protected environment. A service account can, once allowed:
[run a protected environment from CI](/guides/run-from-ci/).

Those answer 403 `forbidden`. A token that lacks a permission gets 403 with a message naming it,
such as `This token does not have the Edit suites permission`. A wrong, revoked or expired token
answers 401 `token_invalid`; a workspace the token's owner cannot see answers 404.
**Settings › Audit** shows, for each change a token made, that it was a token and which one, and for
a change of settings, the old and new values.

Agents can use the same token [over MCP](/guides/connect-an-agent/).

## Call the API

Paths are under `/api/v2` on the address you open Beetle Lab on. Pass the header file with
`-H @file`, so the token never appears in a command line or the process list:

```sh
ORIGIN=http://127.0.0.1:4567
curl -fsS -H @"$HOME/.beetle-lab-token" "$ORIGIN/api/v2/organizations?limit=10"
```

Find the IDs you need by listing organisations, then
`/organizations/{organizationId}/workspaces`, `…/suites` and `…/suites/{suiteId}/revisions`.
The [HTTP API reference](/reference/api/#recipes) has more recipes.

## Start a run and wait for it

Write the request to a file. Choose a new `requestId` for each new run and keep it with
the file: sending the same file again replays the first request instead of starting a
second run.

```json
{"scope":{"kind":"workspace","organizationId":"0b9f3c1e-6c1a-4d5e-9f00-2a7d3c4b5e61","workspaceId":"5d2e8f40-1b3c-4a6d-8e9f-0c1d2e3f4a5b"},
 "requestId":"7c4e2a10-3b5d-4f6e-8a9b-1c2d3e4f5a6b","revisionId":"9e8d7c6b-5a49-4382-9716-0a1b2c3d4e5f",
 "engineProfile":"k6-local",
 "budget":{"cpuMillis":1000,"memoryBytes":536870912,"pids":128,"timeoutMs":300000,"outputBytes":67108864},
 "executionPolicy":{"mode":"parallel","preferIdle":false}}
```

```sh
WS="$ORIGIN/api/v2/organizations/$ORG/workspaces/$WORKSPACE"
curl -fsS -H @"$HOME/.beetle-lab-token" -H 'Content-Type: application/json' \
  --data-binary @run.json "$WS/runs"
```

The reply is the run with `202 Accepted`. Read `GET $WS/runs/$RUN` every few seconds until
`state` is `finished`, `cancelled` or `errored`, then read `GET $WS/runs/$RUN/result`. Fail
the build on the result's declared outcome; do not recompute it from metrics.

A queued run is not a validated or passed test: the engine validates the configuration
when the run is admitted. Cancel with `POST $WS/runs/$RUN/cancel` and a body of `scope`
and a new `requestId`. A cancellation records your request; read the run to see it end.

## The helper script

The checkout ships `tools/release/api.sh`, a small POSIX script around `curl` for CI.
Set `BEETLE_ORIGIN` and `BEETLE_TOKEN_FILE` (the header file, mode `0600`):

| Command                        | Does                                                             |
| ------------------------------ | ---------------------------------------------------------------- |
| `api.sh get PATH`              | Reads `PATH` and prints the body                                 |
| `api.sh post PATH FILE`        | Posts a JSON file (`-` reads standard input) and prints the body |
| `api.sh wait-run PATH [SECS]`  | Reads a run every 2 s until it ends, up to 600 s by default      |
| `api.sh download PATH OUT SHA` | Writes an export to a new file and checks its SHA-256            |

It exits 0 on success, 22 on an HTTP error (the body goes to standard error), 75 if the
run is still going at the deadline, 1 if a download does not match and 2 on bad usage.
Waiting ends only the script; the run carries on and keeps its budget.

## When the outcome is unknown

If a reply to a start, cancel or export is lost, send the **same** request file again.
The installation answers with the original result for the same `requestId`; a new ID may
start a second run. Changes answer 503 with `retryable: true` while storage or an upgrade
is busy; retry them the same way.
