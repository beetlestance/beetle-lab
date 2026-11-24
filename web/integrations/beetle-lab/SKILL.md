---
name: beetle-lab
description: Write k6 suite configurations, start and watch HTTP load tests, read and compare their results, and export standalone k6 scripts through a local Beetle Lab installation's public API. Use when the user asks to load test, performance test or find the capacity of an HTTP service with Beetle Lab.
---

# Beetle Lab

You drive the user's own Beetle Lab installation over its public HTTP API, as the
web app does. This skill does not install an MCP server and gives no permission to
test a target the user has not named. Keep to the target, workspace and resource
budget the user asked for.

## Before the first call

1. Get the exact origin the user opens Beetle Lab on, port included (for example
   `http://127.0.0.1:8080`; a private-network installation uses its `https://` address).
2. Download `/reference/public-api.json` (operations and schemas) and
   `/reference/k6-config.json` (the suite schema) from that origin. Keep them on
   disk and extract only the operations and `$ref` definitions you need. Use only
   operations marked `implementation: implemented`.
3. Open a session. Keep a cookie jar. POST `{}` to `openLocalBrowserSession`
   (`/api/v2/auth/local`) with `Content-Type: application/json`, `X-Beetle-Local: 1`
   and `Origin` equal to the origin. Send the returned CSRF value as `X-Beetle-CSRF`
   on every later change. A paired installation needs the user's pairing token instead;
   never guess one. Never print cookies or CSRF values, or put them in files or URLs.
4. `listOrganizations`, then `listWorkspaces`; use the workspace the user names.
   Every scoped body carries `"scope": {"kind": "workspace", "organizationId": …, "workspaceId": …}`.

Use only `/api/v2`. Never read the agent credential, call Docker or `/runner/v1`,
or work around a refusal. A 401 or 403 is an access problem to report.

## Worked example

A suite revision's `config`. It checks a product API at a held arrival rate, and
fails if p95 latency reaches 300 ms or more than 1% of requests fail.

```json
{
  "version": 1, "target": "https://shop.example.test",
  "readiness": {"path": "/health", "attempts": 10, "intervalMs": 1000, "timeoutMs": 2000, "wallBudgetMs": 30000, "expectedStatus": 200, "assertions": []},
  "datasets": [
    {"id": "users", "kind": "inline", "selection": "byVu", "rows": [{"name": "ada", "plan": "pro"}, {"name": "lin", "plan": "free"}]},
    {"id": "products", "kind": "range", "selection": "random", "column": "id", "start": 1, "end": 500, "step": 1}
  ],
  "secrets": [{"name": "api_token", "provider": "env", "locator": "SHOP_API_TOKEN", "version": "1"}],
  "requests": [
    {"id": "product", "name": "Get product", "method": "GET", "path": "/products/{{data.products.id}}", "query": {"plan": "{{data.users.plan}}"}, "headers": {"Authorization": "Bearer {{secret.api_token}}"}, "assertions": [
      {"id": "ok", "required": true, "kind": "statusEq", "value": 200},
      {"id": "has_id", "required": true, "kind": "jsonExists", "path": "$.id"},
      {"id": "in_stock", "required": false, "kind": "jsonCompare", "path": "$.stock", "operator": "gte", "value": 1}
    ] },
    {"id": "cart", "name": "Add to cart", "method": "POST", "path": "/cart", "query": {}, "headers": {"Authorization": "Bearer {{secret.api_token}}"}, "body": {"kind": "json", "value": {"user": "{{data.users.name}}", "productId": "{{data.products.id}}", "qty": 1}}, "assertions": [{"id": "created", "required": true, "kind": "statusFamily", "value": 2}]}
  ],
  "loadPlan": { "version": 1,
    "scenarios": [ {"id": "steady", "name": "steady", "executor": "constant-arrival-rate", "rate": 50, "timeUnit": "1s", "duration": "5m", "preAllocatedVUs": 20, "maxVUs": 100, "startTime": "0s", "gracefulStop": "30s"} ],
    "slos": [ {"id": "p95", "metric": "http_req_duration", "stat": "p95", "operator": "<", "value": 300},
      {"id": "errors", "metric": "http_req_failed", "stat": "rate", "operator": "<", "value": 0.01} ] },
  "selections": [ { "scenarioId": "steady", "entries": [
    {"requestId": "product", "weight": 4, "wait": {"durationMs": 500, "jitterMs": 250}},
    {"requestId": "cart", "weight": 1, "wait": {"durationMs": 1000, "jitterMs": 500}} ] } ]
}
```

What to change, and the rules the schema and compiler enforce:

- `target` is the origin under test; request `path`s start with `/`. Every field is
  required unless noted; `query` and `headers` may be `{}`.
- Templates: `{{data.DATASET.COLUMN}}` and `{{secret.NAME}}`, nothing else. Values are
  always text. `readiness` may use secrets but not datasets.
- Datasets: `inline` rows, `range` integers, or `csv`/`json` from an uploaded input
  (`"input": {"id", "sha256", "bytes"}` after `createInput` and `sealInput`).
  `selection` is `random` or `byVu`.
- Secrets are references the installation resolves: use the `provider` and `locator`
  of a secret the user says is configured, never a credential. No `version` makes
  reproducibility unknown, and a revision with secrets cannot be exported.
- Assertions: `statusEq`, `statusFamily`, `bodyContains`, `headerExists`,
  `headerEquals`, `headerContains`, `jsonExists`, `jsonEquals`, `jsonContains`,
  `jsonCompare` (`lt`, `lte`, `gt`, `gte`). JSON paths are simple: `$.a.b[0]`.
  `required: true` failures count against the run; others are reported only.
- Executors and their fields beyond `id`, `name`, `startTime`, `gracefulStop`:
  `constant-arrival-rate` (`rate`, `timeUnit`, `duration`, `preAllocatedVUs`, `maxVUs`);
  `ramping-arrival-rate` (`startRate`, `timeUnit`, `stages` of `{duration, target}`,
  `preAllocatedVUs`, `maxVUs`); `constant-vus` (`vus`, `duration`); `ramping-vus`
  (`startVUs`, `stages`, `gracefulRampDown`); `shared-iterations` and
  `per-vu-iterations` (`iterations`, `vus`, `maxDuration`); `ramp-until` (below).
- Durations are whole numbers with `ms`, `s`, `m` or `h`. IDs match
  `^[A-Za-z_][A-Za-z0-9_-]{0,63}$` and must be unique; request names must be unique.
- Every scenario needs a `selections` entry; weights pick which request each
  iteration sends.
- SLO stats must suit the metric: latency metrics take `avg`, `min`, `max`, `med`,
  `p50`, `p90`, `p95`, `p99`; `http_reqs`, `iterations`, `dropped_iterations` take
  `count` or `rate`; `http_req_failed` takes `rate`; `vus` takes `value`.
- No shell hooks, scripts or free-form JavaScript exist. If the schema cannot express
  the test, say so; do not invent fields.

## Recipes

### Create, run and wait

1. `createSuite` with `scope`, a new UUID `requestId` and `name`.
2. `createSuiteRevision` with `scope`, `requestId`, `expectedVersion` (the suite's
   `version`), `"engineId": "k6"`, `"configVersion": 1` and `config`. A 4xx here
   names what is wrong with the config: fix that and save again.
3. Size the budget (next section), then `createRun` with `scope`, `requestId`,
   `revisionId`, `engineProfile` (one your settings allow; new installations have
   `k6-local`), `budget` (`cpuMillis`, `memoryBytes`, `pids`, `timeoutMs`,
   `outputBytes`) and `executionPolicy` (`{"mode": "parallel", "preferIdle": false}`;
   `isolated` reserves the whole pool).
4. Poll `getRun` at least 250 ms apart, up to the user's deadline or 100 reads.
   While `state` is `queued`, read `getRunQueue` and report its `waiting` and
   `capacityBlockReason` rather than just "queued".
5. When `state` is `finished`, `cancelled` or `errored`, report the run's `outcome`
   and `reason`, and read `getRunResult` for the SLO and check results. Give the result page link
   `/organizations/{organizationId}/workspaces/{workspaceId}/runs/{runId}`.

A deadline passing does not cancel the run. Use `cancelRun` only when the user asks.

### Compare runs

`compareRuns` with `scope`, `runIds` (2 to 4 finished runs, baseline first) and
`"metric": null`. Compare runs of the same revision, or say what changed between
revisions; also say when budgets or engine profiles differ.

### Find the saturation rate

Use `ramp-until`: `startRate`, `stepRate`, `stepDuration`, `maxRate` (at most 128
steps), `timeUnit`, `preAllocatedVUs`, `maxVUs` and a `stopRule` shaped like an SLO,
for example `{"id": "too_slow", "metric": "http_req_duration", "stat": "p95",
"operator": ">", "value": 500}`. When the rule fires, every scenario stops and the
rate at that point is the limit. Reaching `maxRate` first is `inconclusive`: raise
`maxRate` and run again. Give `maxVUs` room for the slow end of the ramp.

### Export a standalone script

`getExportProfiles`, then `createExport` for the revision (the `createRun` fields
plus `options` with `scriptTimeoutMs` and `maximumBuildBytes`), or `createRunExport`
for what a run executed. Poll `getExport`; when it finishes, download the script and
check its SHA-256. An export builds a script and sends no traffic. No profile means
exports are unavailable here; do not fall back to running k6 yourself.

## Size budgets to the target, then check the pool

Pick each run's budget from what the test needs, not from what is free: `timeoutMs`
above the load plan's total duration plus grace periods, memory for `maxVUs`, and
`outputBytes` for the metrics and logs it will write. Before `createRun`, read
`getInstallationStatus` (pool limits and use) and `getWorkspaceRetentionStatus` or
`listWorkspaceRetention`. Kept results stay charged to the output pool, so a pool can
be full with nothing running. Never shrink `outputBytes` to fit a full pool: the run
then stops at `output_limit` with an incomplete result. Report the shortfall and ask
the user to delete runs they no longer need or raise the pool. Never delete results
yourself unless asked. Run `isolated` or pool-sized tests one at a time.

## What an outcome means

| You see | Meaning | Do |
| --- | --- | --- |
| `outcome: passed` / `failed` | The run met / did not meet its pass rules | Report each failed SLO or check with its value |
| `inconclusive` | Not enough evidence to judge, or `ramp-until` reached `maxRate` | Say why; for a ramp raise `maxRate` |
| `reason: invalid_config` | The engine rejected the saved config | Fix it and save a new revision |
| `output_limit` | The run wrote more than `outputBytes` | Raise `outputBytes`, or free retained output first |
| `memory_limit`, `timeout` | The budget was too small for the plan | Raise `memoryBytes` or `timeoutMs` |
| `budget_unavailable` | The budget does not fit settings or the pool | Read settings and installation status |
| `clock_integrity` | The host clock jumped, so timing cannot be trusted | Run again; report it if it repeats |
| `artifact_incomplete`, `execution_lost` | Results are partial | Keep the partial figures marked as partial |
| Queue `output_unavailable` | Waiting for output space in the pool | See the budget section; do not shrink the run |
| `dropped_iterations` above 0 | Too few VUs for the arrival rate: a config problem, not a service one | Raise `preAllocatedVUs` and `maxVUs` |
| Required check failures with 2xx responses | The service answered, but with the wrong body or headers | Check the assertion and the response |
| `http_req_failed` above 0 | Requests k6 counted as failed: transport errors or error statuses | Report them by endpoint |

Queued or accepted is not passed. Keep missing metrics and partial coverage visible.

## Changes and retries

Each change carries a new UUID `requestId`, plus `expectedVersion` where the schema
asks. Keep the exact body until you know the outcome. If a reply is lost, send the
same body with the same `requestId` once; never retry with a new ID, which can start
a second run. Report anything still unknown after that one retry.

Download artifacts through `listRunArtifacts` and their content routes, within their
declared size, and check each SHA-256. Never rerun traffic to replace a lost download.
