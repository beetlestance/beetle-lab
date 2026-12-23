---
title: Install
description: Start Beetle Lab with Docker Compose on your computer or a server, open the UI and keep your data between restarts.
sidebar:
  order: 1
---

Beetle Lab runs as a set of Linux containers. You need Docker with Docker Compose
on amd64 or arm64. No host Node.js is needed to run it.

## Requirements

The CPU and memory figures are what Docker itself can use: on Docker Desktop, set
them under **Settings → Resources**.

|               | Minimum                                                                                      | Recommended                              |
| ------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------- |
| CPU           | 4 CPUs                                                                                       | 6 or more                                |
| Memory        | 1 GiB                                                                                        | 2 GiB or more                            |
| Disk          | About 1.6 GB for the images, plus room for results                                           | Several GB more if you build from source |
| Storage speed | Local SSD-class storage for the data volume: durable writes (fsync) at p99 of 100 ms or less | A local SSD or NVMe disk                 |
| Platform      | Linux containers on amd64 or arm64: Docker Engine with Compose, or Docker Desktop            |                                          |

The backend, agent, frontend and chart worker keep 3.1 CPUs and 832 MiB for themselves, plus a
headroom of 0.25 CPU and 128 MiB. Runs share everything else, so with 2 GiB they get
about 1 GiB between them; each run's k6 container needs at least 0.25 CPU and
64 MiB. Load generation is usually limited by CPU, so more CPUs mean higher request
rates. Results grow with every run; [retention](/concepts/retention/) removes old ones.

### Storage

Beetle Lab writes every change durably: each SQLite commit waits for an fsync. The
backend and agent stop if opening or migrating a database makes no progress for 5 s,
so a slow disk only lengthens the first start (about 56 fsyncs), but a disk that stops
fails it. At about 100 ms per fsync, queued writes already take seconds. A local SSD
commits in a few milliseconds, so the requirement is a p99 of 100 ms or less for
durable writes on the data volume.

- **Docker Desktop:** keep the default named volume `beetle-lab-data`. Do not
  replace it with a bind mount of a folder on your Mac or Windows disk; file
  sharing into the Docker VM is much slower.
- **Network file systems:** do not put the data volume on NFS, SMB/CIFS or sshfs.
  Their fsync is slow and has no upper bound.
- **Cloud and VPS disks:** burst-credit volumes can fall to tens of IOPS once the
  credit runs out. On a disk limited to 20 write IOPS, durable commits measured
  p50 97 ms and p99 584 ms. Choose provisioned or local SSD storage for a server.

Setup measures the data volume on every start with 30 durable commits. Above the
target it prints `storage_slow` with the p50 and p99 to `docker compose logs setup`,
then carries on: it only warns, because laptop disks vary too much for a hard limit.
The [launcher](#launcher-for-a-separate-directory) runs the same check on every `up` and
prints the warning in your terminal.
To measure the volume yourself, see [Storage is slow](/reference/troubleshooting/#storage-is-slow).

## Start it

Download the release's Compose file into an empty directory and start it. No source
checkout is needed:

```sh
mkdir beetle-lab && cd beetle-lab
curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/latest/download/docker-compose.yml
docker compose up -d
```

Open <http://127.0.0.1:4567>. The browser signs you in automatically as the
administrator; there is no password or startup token in the default setup.

The first start pulls the images from `ghcr.io/beetlestance/beetle-lab`, pinned to
that release by digest, and prepares a private installation in the Docker volume
`beetle-lab-data`. It holds your configuration, suites, inputs and results; no data
is kept in the directory. `docker volume rm` or Docker Desktop's
**Clean / Purge data** deletes all of it. An installation set up before this
release kept its data in `.beetle/`; [move it once](/guides/move-data-to-volume/).

Stop the installation with:

```sh
docker compose down
```

Stopping keeps the volume and all data. Starting again reuses the same images,
identity and data.

After you start a newer release's images, startup stops with `upgrade_required`
instead of moving your data to the new images on its own. Follow
[Upgrade an installation](/guides/upgrade/) to back up, migrate and activate.

:::tip[Testing a service on your own computer]
Containers cannot reach `localhost` on your machine. On Docker Desktop, point
targets at `http://host.docker.internal:PORT` instead.
:::

### Use your own Compose file

The downloaded file is yours to change, for example the port, bind address or
container limits. You can also write your own: use the published images
`ghcr.io/beetlestance/beetle-lab:<version>-<role>`, where `<role>` is `frontend`,
`backend`, `agent`, `installer`, `engine` or `export`, for example `2.0.2-backend`.
Setup downloads the agent, engine and export images it is given if the host does not have them. It does not use your
`docker login`; for images behind one, run `docker compose pull` first or list all of them as services, as the released file does.
To swap one image without editing the file, set its variable, such as
`BEETLE_BACKEND_IMAGE`. Each release also carries `env.example`, every setting with its
default; copy it to `.env` next to `docker-compose.yml` and change what you need.

### Build from source

To run your own changes, start from a checkout of the repository instead:

```sh
docker compose up --build -d
```

## Run it on a server

Run the same command on the server, then forward the UI port from your computer:

```sh
ssh -N -L 4567:127.0.0.1:4567 user@your-server
```

Open <http://127.0.0.1:4567> locally. Tests and engines run on the server; only the
browser runs on your computer.

If you are the only user and reach the server over a VPN or another private
network, you can instead open it at an `https://` address through a reverse proxy;
see [Open it over a private network](/guides/private-network/). You can switch an
existing installation later with the offline address change described there.
Do not expose it to the internet: there is no password.

## Launcher for a separate directory

A checkout of the repository also ships a launcher that keeps an installation in a directory
of your choice, with explicit status and stop commands:

```sh
./deploy/local/beetle up --directory "$HOME/.beetle-lab"
./deploy/local/beetle status --directory "$HOME/.beetle-lab"
./deploy/local/beetle stop --directory "$HOME/.beetle-lab"
```

The directory's parent must exist, and the path must be absolute with no symbolic
links. Use `--port` to choose another UI port and `--socket` for a non-default
Docker socket, for example `$HOME/.docker/run/docker.sock` on Docker Desktop.

## What gets installed

| Container | Role                                       | Reachable from                                              |
| --------- | ------------------------------------------ | ----------------------------------------------------------- |
| Frontend  | Serves the UI and forwards API calls       | Your browser, on loopback unless you turn on network access |
| Backend   | API, metadata, results and reports         | The frontend only                                           |
| Agent     | Admits runs and controls engine containers | The backend only                                            |
| k6 engine | One disposable container per run           | Your test targets only                                      |

A fresh install sizes the execution pool from what Docker has, less the control
containers' 3.1 CPUs and 832 MiB, and starts with manual retention. Give Docker
at least 4 CPUs and 1 GiB. Organisation caps in settings divide that share; an
older installation moves to it with a [capacity change](/guides/change-capacity/).

## Before you rely on it

- Beetle Lab is a single-administrator tool. Anyone who can reach the UI can run
  tests and control engine containers.
- The agent has access to the Docker socket, which means control of the Docker
  host. Install it only where you trust the administrator and the test code. See
  [trust and security](/concepts/security/).
- Back up with the [backup and restore](/guides/backup-and-restore/) procedure,
  not by copying the volume while it runs.

Next: [run your first test](/start/first-test/).
