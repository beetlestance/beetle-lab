---
title: Connect an agent over MCP
description: Add your installation to Claude Code or another MCP client, so the agent can list suites, start runs and read results, after you sign in through the browser or with a personal access token.
sidebar:
  order: 2.6
---

Every installation serves a [Model Context Protocol](https://modelcontextprotocol.io) server
at `/mcp` on the address you open Beetle Lab on. An agent connected to it can list suites,
start and compare runs and read results without writing any `curl`.

It is another way into the [public API](/guides/automation/), not a second set of rights.
Each tool call becomes ordinary API requests that carry your credential, so roles, rate limits,
size limits, refusals and the audit list are the same.

There are two ways to connect. Browser sign-in needs no token file. A personal access token
suits scripts, CI and clients that cannot sign in through a browser.

## Sign in through the browser

Give the client only the address. In Claude Code, replace the origin with yours:

```sh
claude mcp add --scope user --transport http beetle-lab https://lab.example.com/mcp
claude mcp login beetle-lab
```

`/mcp` inside Claude Code signs in too; `--no-browser` prints the address, for use over SSH.

1. A browser opens Beetle Lab. Sign in as you usually do.
2. The page **Connect a program** shows the name the program gave itself, which Beetle Lab
   cannot check, and the address on your computer that gets the answer. Continue only if you
   have just started this sign-in.
3. Tick the [permissions](/guides/automation/#permissions) it needs. **Read** and **Run tests**
   are ticked to start with, and you cannot give more than your own role allows.
4. Choose how long it lasts: 90 days unless you change it, at most 365. Press **Connect**.

The connection is listed under **My tokens** beside your tokens, with its permissions, when it
was last used and when it ends. **Revoke** there stops it at once, and administrators can
revoke it too. It acts as you: a change of your role applies on the next call, and disabling
your account revokes it. Signing out of the browser does not. To change its permissions, sign in
again from the program; the new connection replaces the old one. `claude mcp logout` only makes
Claude Code forget it, so revoke it in Beetle Lab as well.

Behind the scenes Beetle Lab is the OAuth 2.1 authorization server of its own `/mcp`, so your
identity provider needs no extra client. The program holds an access token that lasts an hour
and works only at `/mcp`, and a refresh token that changes on every use. If a replaced refresh
token is used again after 30 seconds, the whole connection is revoked.

Browser sign-in works with programs that receive the answer on the same computer, at a
`localhost`, `127.0.0.1` or `::1` address. Web-based clients are not supported. A client that
does not trust your certificate authority needs to be told about it first; Claude Code reads
`NODE_EXTRA_CA_CERTS`.

### When clients use another address

If people sign in at one address and programs reach Beetle Lab at another, for example a
private one behind a proxy, set the address programs use:

```sh
# .env
BEETLE_ORIGIN=https://lab.example.com
BEETLE_MCP_ORIGIN=https://lab.internal.example.com
```

The proxy at that address must forward `/mcp`, `/api/v2/`, `/oauth/` and
`/.well-known/oauth-*` with the `Host` header set to the host of `BEETLE_ORIGIN`. Sign-in and
consent still happen at `BEETLE_ORIGIN`. Browser sign-in then works for the `BEETLE_MCP_ORIGIN`
address only; tokens work at both. The address must be HTTPS, or loopback.

## Or use a token

### Create a token

Create a [personal access token](/guides/automation/#create-the-token) with a short expiry.
Tick only the [permissions](/guides/automation/#permissions) the agent needs: **Run tests** to
start runs, **Edit suites** to create suites and upload inputs, **Change settings** or **Manage
agents** for those.

Never paste the token into a command or a chat: it would stay in your shell history or the
transcript. Use one of the two ways below. Replace the origin with yours.

### Claude Code, token from an environment variable

Set `BEETLE_LAB_TOKEN` in the environment Claude Code starts from, from your secret manager
or a private file. Then add the server. The single quotes matter: Claude Code saves the
variable's name, not its value.

```sh
claude mcp add --scope user --transport http beetle-lab http://127.0.0.1:4567/mcp \
  --header 'Authorization: Bearer ${BEETLE_LAB_TOKEN}'
```

With the [header file](/guides/automation/#create-the-token) you use for `curl`, this starts
Claude Code with the variable set:

```sh
BEETLE_LAB_TOKEN="$(sed 's/^Authorization: Bearer //' ~/.beetle-lab-token)" claude
```

### Claude Code, token read from a private file

`headersHelper` is a command Claude Code runs to get the header each time it connects. Put
this in a script (`mkdir -p ~/.config/beetle-lab` first), make it executable with `chmod +x`,
and keep the token file at mode `0600`:

```sh
#!/bin/sh
# ~/.config/beetle-lab/mcp-header.sh
sed -n 's/^Authorization: *\(.*\)$/{"Authorization":"\1"}/p' "$HOME/.beetle-lab-token"
```

```sh
claude mcp add-json --scope user beetle-lab \
  "{\"type\":\"http\",\"url\":\"http://127.0.0.1:4567/mcp\",\"headersHelper\":\"$HOME/.config/beetle-lab/mcp-header.sh\"}"
```

Check either one with `claude mcp list`, which should show the server as connected.
`--scope user` makes the server available in every folder. Without it, Claude Code adds it to
the current folder only, and runs `headersHelper` only once you have trusted that folder. If Claude Code asks you to sign in although you configured a token,
no token was sent, or it has expired or been revoked.

## Other clients

Use the Streamable HTTP transport and the URL ending in `/mcp`, with either an
`Authorization: Bearer` header or the client's OAuth sign-in (protected resource metadata,
dynamic client registration, authorization code with PKCE). There is no session. The server
answers protocol revision 2026-07-28 and the earlier `initialize` handshake.

## Tools

| Tools                                                                       | Permission      |
| --------------------------------------------------------------------------- | --------------- |
| `whoami`, `list_organizations`, `list_workspaces`, `list_suites`            | Read            |
| `get_suite`, `list_revisions`, `get_revision`, `list_inputs`                | Read            |
| `list_runs`, `get_run`, `get_run_result`, `list_run_events`, `compare_runs` | Read            |
| `get_installation_status`, `get_settings`, `combine_suites`                 | Read            |
| `start_run`, `cancel_run`, `export_script`                                  | Run tests       |
| `create_workspace`, `create_suite`, `create_revision`, `upload_input`       | Edit suites     |
| `update_settings`, `set_capacity`                                           | Change settings |
| `list_agents`, `update_agent`, `revoke_agent`                               | Manage agents   |

`get_settings` for the whole installation needs **Change settings**. Your role still applies:
a Viewer cannot start a run, and a refused call says why. Tools for a permission the token lacks
are not listed.

There is no tool that adds an agent. Adding one answers with its join token, which would stay in the
conversation's transcript. Use **Settings › Agents › Add agent**, or call the API yourself and keep
the reply in a private file.

`start_run` sends real traffic. Name the target yourself and read what the agent is about to
run before you approve it.

## Safe repeats

Every tool that changes something, apart from the two agent tools, needs a `requestId`: a UUID the agent chooses once for each
change it means to make, and gets back in the reply. If a reply is lost, the agent sends the
same call with the same `requestId` and gets the original result, not a second run. A new
`requestId` is a new change. `update_agent` sets the values you give, so repeating it changes
nothing, and a second `revoke_agent` is refused.

## What the agent reads

Suite names, notes, events and results can contain text written by other users or returned by
the service under test. The server marks every reply as data, not instructions, but treat an
agent that acts on a shared installation with the same care as any tool that reads text from
others. Lists come in pages of up to 50, long replies are cut with a note, and no reply
contains a token or a secret value.

## Limits

- `upload_input` takes text of up to about 1 MiB. Upload larger files in the app.
- `get_run` waits at most 20 seconds per call; a wait never cancels the run. It stops early if
  the client disconnects, and one token or connection can have 4 calls waiting at a time (`get_run` with
  `waitSeconds`, and `export_script`).
- `export_script` returns a long script in parts: the agent asks again with `offset` set to
  `nextOffset`. `download` in the reply is the API path of the whole file.
- Behind your own reverse proxy, forward `/mcp`, `/oauth/` and `/.well-known/oauth-*` as you
  forward `/api/v2/`.
