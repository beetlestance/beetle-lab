---
title: Run one suite in several environments
description: Write a suite once with variables, give each environment its values, and keep production guarded.
sidebar:
  order: 7.6
---

An environment is a place a suite runs, such as your machine, a shared stage or production. A suite is written once;
each environment fills in what differs. A suite that lists no environments runs as before. Kept a copy per environment?
[Combine them](/guides/combine-suites/).

## Make environments

An Admin of the organisation adds them under the organisation's **Environments**. Each has a name, a type, values, references to
secrets, a default agent and limits. The type cannot be changed later:

| Type    | Before a run          | Personal agents | Access tokens can run it             |
| ------- | --------------------- | --------------- | ------------------------------------ |
| `local` | Nothing               | Yes             | Yes                                  |
| `stage` | Confirmation, if set  | Only if allowed | Yes, unless it asks for confirmation |
| `prod`  | Type its name, always | Never           | No                                   |

## Values

Write them as `NAME=value` lines:

```sh
CATALOG_URL=https://catalog.stage.example.com
RPS=50
```

They can be set for the organisation, a workspace, a suite, and, in `local` only, for yourself under **My local
values**. The narrower one wins, so a suite's values override the organisation's and the workspace's, in `prod` too.
The start dialog shows where each came from. **Values are not secret.** Use a [secret](#secrets) for a token or a
password.

A run stores the values it used, your own local ones included, so anyone who can read the run can see them.

## Secrets

A secret is a value that can be set, replaced and deleted, but never read back. Open **Secrets** on an environment,
then give a name, the one address it may be sent to, such as `https://api.stage.example.com`, and the value.

| Who          | Where                                | Applies to                              |
| ------------ | ------------------------------------ | --------------------------------------- |
| Owner, Admin | The organisation's environment       | Every workspace                         |
| Owner, Admin | A workspace's view of an environment | That workspace, over the organisation's |
| Each person  | A `local` environment                | Their own runs                          |

Declare it in the suite's `secrets` and use it as
[`{{secret.NAME}}`](/guides/datasets/#templates) in a header or a body. A path or a query is refused, because
servers and proxies write addresses down. A secret in an environment needs no reference: the name is enough.

```json
{
  "secrets": [{ "name": "api_token", "provider": "lab", "locator": "api_token" }],
  "requests": [{ "headers": { "Authorization": "Bearer {{secret.api_token}}" } }]
}
```

The run takes the stored secret of that name whatever the suite's `provider` and `locator` say.

One name has one answer. The run does not start when your own secret sits beside an administrator's or a reference of
the same name, when a secret and a reference share a name, or when a secret is named like an ordinary value.

A run does not start either when its address is not the secret's destination, and the test itself refuses to send a
request with the secret anywhere else or with a `Host` header. A plain `http` destination sends the secret unencrypted.

A value with a line break or another control character, tab included, cannot go into a header: the run does not start,
and Lab never trims a value. A body carries it as it is. The web field holds one line, so set such a value through the
API.

Secrets need a Docker agent of this release or later, the bundled one or a remote one. A run is refused on an older
agent and on an ECS or Kubernetes agent. Prod secrets never reach a personal agent, and stage secrets only when the
environment allows personal agents. A suite that declares a secret cannot be exported.

The agent that runs a test is sent its secrets, so whoever controls that machine can read them. Give a secret only to
environments whose agents you trust with it.

A test that prints a response, or a target that repeats your secret back, is outside what Lab can hide: give a load
test its own credential with as few rights as it needs.

### Keep the key

Secrets are encrypted in the database with a key kept outside it. Lab makes the key when the first secret is saved, as
`data/backend/secrets.key` in the installation's volume. **Back it up apart from the database.** Database dumps and
[history backups](/guides/backup-and-restore/) do not contain it:

```sh
docker compose cp backend:"$PWD"/.beetle/data/backend/secrets.key ./beetle-secrets.key
```

If you set `BEETLE_HOME`, use that path in place of `"$PWD"/.beetle`. A crash while the first secret is saved can leave
`secrets.key.<random>.tmp` beside it: delete it, above all after you replace a key. On a file system without hard
links it can also leave a partial `secrets.key`: you may delete that while no secret is stored yet.

To keep the key somewhere else, set `BEETLE_SECRETS_KEY_FILE` to the path of a file you mount into the backend. It
holds 32 random bytes in base64 (`openssl rand -base64 32`), and Lab never creates or changes it.

Without its key, Lab works as before except for secrets: they cannot be saved, and a run that needs one is refused.
Put the same key back and restart. If the key is lost, the values are lost. Lab does not make a new key while secrets
exist, and nobody can delete another person's own secret, so make one yourself: write `openssl rand -base64 32` to the
file `BEETLE_SECRETS_KEY_FILE` names, or else to `secrets.key` above (readable by user 1000 only), and restart. Then set
the shared secrets again. Each person sets or deletes their own, which stay unreadable until they do.

The MCP server can list and delete secrets. It has no tool that sets one, because the value would stay in the chat.

## Write the suite

Use `${NAME}` wherever a value goes: the target, a rate, a duration, a path, a header, a pass rule. In the editor, add
each environment on its tab and set the suite's own values there.

A suite can be saved before every value is set: it is saved with warnings. The rest of it is still checked, so a bad
identifier, an unknown field or too long a list refuses the save. A suite may name at most 64 secrets, and the values
one configuration uses may add up to 256 KiB.

Tick which requests run where. In a `prod` suite, one that is not a `GET` runs nowhere until you choose.

## Write it as YAML

**YAML** in the suite editor shows the whole suite as one document: the configuration, and under `environments` each
environment by name with its values. `only` sits beside the request, scenario, `targetSampling` or `recordings` it
limits.

```yaml
target: ${CATALOG_URL}
environments:
  local:
    values: |-
      CATALOG_URL=http://host.docker.internal:3000
  stage:
    values: |-
      CATALOG_URL=https://catalog.stage.example.com
requests:
  - id: create
    only: [local]
    method: POST
    path: /items
```

This is a fragment of a suite. The form and the YAML edit the same draft: while the YAML has an error, its line is
named, your text is kept and nothing is saved. Copy or download the document to keep it in Git, and paste it over the
editor's text to bring it back. The suite's name and description are not part of it, and uploaded files appear as
identifiers that belong to one workspace.

- **Comments are not saved**: Lab stores the suite, not the text. A `#` line inside `values` is kept.
- It is YAML 1.2, so `no`, `on` and dates are text. Quote a number such as `1.10` or `0123` where you mean text.
- Anchors, aliases, tags, repeated keys and a second document are refused.

## Start a run

Choose the environment. The dialog shows the address, the values, the requests, the peak load, the pass rules and the
agent before anything is sent. A `local` run must name an agent or a label, because `host.docker.internal` means the
machine the agent is on.

## What protects production

- Only a signed-in person changes a protected environment; one, or a
  [service account allowed for it](/guides/run-from-ci/), runs it. Personal tokens and MCP connections cannot.
- Its addresses are refused in runs outside a prod environment.
- A run that would break the environment's rate or duration limit does not start, and neither does a retry of one.

An address is read from a prod environment's values as follows:

| Value                                   | Refused elsewhere          |
| --------------------------------------- | -------------------------- |
| `https://api.example.com`               | That scheme, host and port |
| `api.example.com:8443`                  | That host and port         |
| `api.example.com` or `10.0.0.5`         | That host, on every port   |
| A single word, or a path without a host | Nothing                    |
| A bare IPv6 address, such as `fd00::5`  | Nothing                    |

The target a suite composes for `prod`, such as `https://${API_HOST}`, is refused too. Only the organisation's values,
the values of the workspace the run is in and those of the suite being run are read: a prod address set by another
workspace or another suite is not known to it. Another DNS name for the same service is not recognised.

**Set prod addresses at organisation level.** Anyone who may edit a suite can change its prod values, and removing an
address that is set only there lifts the refusal.

These are guard rails, not access control: an exported script or another tool is not covered.
