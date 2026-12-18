# Source development

`npm start` runs `docker compose up --build -d`; see the [root README](../../README.md).
This guide covers running the backend, agent and web app from source. Release
qualification is tracked in the [backlog](../plans/backlog.md).
Use Node 24.12+ and the locked development dependencies (`npm ci`).

## Create a private development installation

The explicit [fresh provisioner](../system/contracts/installation.md#offline-provisioning) creates coherent
private backend/agent configuration, token, Journal and authority gate. Supply an
owned private request file matching [ProvisionRequest](../../tools/install/types.ts):
settings/policy/manifest are explicit, and the named images/network must already
exist. Provisioning performs read-only Docker inspection and creates no containers.
It never guesses host capacity or resets an interrupted/existing installation.

```sh
npm run build:api
npm run build:agent
node --import tsx tools/install/cli.ts \
  --request /absolute/private/provision.json \
  --agent-worker "$PWD/agent/dist/worker.js" \
  --backend-worker "$PWD/app/dist/worker.js"
```

This is an advanced source-development path; normal installations use Compose.
Run as the request's non-root uid/gid. New directories use 0700 and files 0600.
An interrupted receipt requires explicit recovery; no automatic data reset exists.
Ready replay is offline and requires unchanged request/image pins and exclusive
authority. Subsequent serving startup retains its normal missing/restore fences.
Keep the installation identity and its private data across restarts.
The command prints configuration paths, never the generated token value.

## Start backend and frontend

```sh
npm run build:api
BEETLE_CONFIG_FILE="$PWD/.agent-output/dev/config/installation.json" \
BEETLE_AGENT_CONFIG_FILE="$PWD/.agent-output/dev/config/backend-agent.json" \
BEETLE_DATA_DIR="$PWD/.agent-output/dev/backend" \
BEETLE_EXTERNAL_ORIGIN=http://127.0.0.1:5173 npm run start:api
```

In another terminal run `npm run dev:web`, then open `http://127.0.0.1:5173`.
The development proxy preserves Host and forwards `/api/v2` to port 4311. The
loopback UI opens automatically; no token is printed or pasted. Its HttpOnly
session persists across backend restarts for its remaining 8 h lifetime. Expiry
renews through a same-origin exchange; logout stays signed out until reconnect.
`BEETLE_LOCAL_ACCESS=paired` selects the advanced one-time-token profile for
automation/developer workflows. It retains the existing 15 min token and 8 h session
limits; that profile requires restart after token consumption/expiry.

Only a fresh, trusted agent observation can resolve effective resource settings.
An unreachable agent, mismatched profile or expired source leaves capacity unavailable.
The backend samples its own storage independently and retains original source expiry.

Backend defaults to loopback port 4311. `BEETLE_LISTEN_PORT` selects 1–65535;
`BEETLE_LISTEN_HOST=0.0.0.0` is reserved for the private backend container network behind the
bundled frontend proxy; refusal hints rely on it ([decision 035](../decisions.md#035-a-refusal-names-a-loopback-origin-to-a-loopback-peer-only)).
The externally visible origin must remain canonical loopback in this release.
The data directory must exist, belong to the backend user and have mode 0700.
Config must be regular, single-linked, 32 KiB or smaller and not group/other writable.
Startup creates private `inputs/staging` and `inputs/published` children. Existing
unsafe roots are rejected. Pending publication/deletion is recovered in bounded
background pages; ordinary published inputs are not periodically rehashed.
The workspace Inputs view supports one browser-selected file up to 8 MiB, explicit recovery
after interruption, and verified download from selected current published status.
Upload drafts remain in memory and retire on workspace/session departure; partial
backend inputs can remain for explicit inspection/deletion.
