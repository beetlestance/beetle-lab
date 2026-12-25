---
title: Run a protected environment from CI
description: Let a service account run a suite in prod, or in a stage environment with confirmation, and fail the job when the run does not pass.
sidebar:
  order: 2.1
---

A [personal access token](/guides/automation/) never runs a protected environment (`prod`, or `stage` with
confirmation). A pipeline does that with a **service account**: a machine identity your identity provider issues tokens
for. This needs [OpenID Connect sign-in](/guides/sign-in-oidc/).

## Allow the service account

The Owner or an installation Admin does this in the browser:

1. [Register the service account](/guides/sign-in-oidc/#service-accounts-machine-identities) under **Settings >
   Service accounts**.
2. Give it **Executor** under the organisation's **Members**, on the whole organisation or on chosen workspaces.
3. Open **Protected runs** beside it and tick each environment it may run. None is ticked to start with, and an
   environment added later is not ticked.

**Know what this allows.** Anyone who can edit suites, AI agents with an edit token included, then decides what CI
sends to that environment. The environment's limits on request rate and duration cap it, so set both before you allow
a machine. Without a limit there is none. An environment marked **admins only** still refuses a service account.

Untick an environment, take the account's role away, or disable or delete the account, and its unfinished
runs there are cancelled. Marking an environment **admins only** cancels its queued ones when they would start, and a
running one at the next change to the account.

If the environment stops being protected or is archived, it is unticked for every service account. Protect it again and
you have to tick it again, also for a run that is still queued.

## The pipeline script

It needs `curl`, `jq` and `uuidgen`. Keep the client secret in your CI's secret store.

```sh
#!/bin/sh
set -eu

: "${ORIGIN:?}" "${TOKEN_URL:?}" "${CLIENT_ID:?}" "${CLIENT_SECRET:?}"
: "${ORG:?}" "${WORKSPACE:?}" "${SUITE:?}" "${ENVIRONMENT:?}"   # IDs
export CLIENT_ID CLIENT_SECRET
WS="$ORIGIN/api/v2/organizations/$ORG/workspaces/$WORKSPACE"
umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

# Provider tokens are short-lived, often a few minutes: get a fresh one before each call.
token() {
  jq -nr '"grant_type=client_credentials&client_id=\(env.CLIENT_ID | @uri)&client_secret=\(env.CLIENT_SECRET | @uri)"' |
    curl -fsS --data-binary @- "$TOKEN_URL" |
    jq -r '"Authorization: Bearer " + .access_token' >"$dir/auth"
}
# call PATH [BODY_FILE]: the header comes from a file, so the token is in no command line.
call() {
  token
  status=$(curl -sS -o "$dir/reply" -w '%{http_code}' -H @"$dir/auth" \
    ${2:+-H 'Content-Type: application/json' --data-binary @"$2"} "$WS$1")
  if [ "$status" -ge 400 ]; then
    echo "HTTP $status from $1:" >&2
    cat "$dir/reply" >&2
    exit 1
  fi
  cat "$dir/reply"
}

# 1. The suite's current revision, and the workspace's engine profile.
revision=$(call "/suites/$SUITE" | jq -er .currentRevisionId)
profile=$(call /settings | jq -er .effective.runDefaults.engineProfile.value)

# 2. Preview. It sends no traffic.
jq -n --arg org "$ORG" --arg ws "$WORKSPACE" --arg rev "$revision" --arg env "$ENVIRONMENT" \
  '{scope: {kind: "workspace", organizationId: $org, workspaceId: $ws}, revisionId: $rev, environmentId: $env}' \
  >"$dir/preview.json"
call /runs/preview "$dir/preview.json" >"$dir/preview"
jq '{address, peakRequestsPerSecond, durationMs, problems, sizeProblems, refusal}' "$dir/preview"
digest=$(jq -er 'select(.refusal == null and (.problems | length) == 0) | .digest' "$dir/preview") ||
  { echo 'The run cannot start; see the preview above.' >&2; exit 1; }

# 3. Start exactly what was previewed. One requestId means one run, however often the file is sent.
jq --arg id "$(uuidgen | tr 'A-F' 'a-f')" --arg digest "$digest" --arg profile "$profile" \
  '. + {requestId: $id, expectedDigest: $digest, engineProfile: $profile,
        executionPolicy: {mode: "parallel", preferIdle: false}}' \
  "$dir/preview.json" >"$dir/run.json"
run=$(call /runs "$dir/run.json" | jq -er .id)
echo "Started run $run of revision $revision"

# 4. Wait, then fail the job unless the run finished and passed. Give the job its own time limit.
while :; do
  call "/runs/$run" >"$dir/run"
  state=$(jq -r .state "$dir/run")
  case "$state" in finished | cancelled | errored) break ;; esac
  sleep 10
done
outcome=$(jq -r .outcome "$dir/run")
echo "Run $run: $state, $outcome"
[ "$state" = finished ] && [ "$outcome" = passed ]
```

Find `ENVIRONMENT` with `GET $WS/environments`, and the other IDs as in
[Automate from CI](/guides/automation/#call-the-api).

## What to expect

- **The newest revision runs.** The digest only makes sure nothing changed between the preview and the start. To run
  only what somebody has looked at, set `revision` to that revision's ID in your pipeline and change it on purpose. The
  environment's values and address are still read at run time.
- **One at a time.** While a run started by a service account is unfinished in a protected environment, a second one
  there is refused with `conflict`. People are not limited by this. Serialise such jobs in your CI.
- **A lost reply.** Send the same `run.json` again: the same `requestId` answers with the first run.
- **A stopped job does not stop the run.** Cancel it with `POST $WS/runs/$RUN/cancel` and a body of `scope` and a new
  `requestId`.
- **No retry.** A service account starts a new run; only people retry one.
- **A record.** **Settings > Audit** names the account, environment, suite, revision, digest and agent choice of every
  protected run it starts (`run.protected_start`). When Lab cancels one because the account lost its permission, the
  row says why (`run.protected_cancel`).
