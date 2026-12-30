# DS SuperAgent in Docker

This directory deploys DS SuperAgent's existing interface as a Docker image: a `dsh web` server (DeepSeek
Harness) with the single `ds-superagent` package installed, ready for a NAS or any always-on
box. The container is the sandbox boundary — see [Permissions](#permissions).

## Requirements

- Docker 24+ with Compose v2.24+ (Docker Desktop, or Docker Engine + the
  compose plugin — `env_file.required` needs 2.24).
- Linux containers, x86-64. arm64 builds should work (`node:24-bookworm-slim` is
  multi-arch) but are untested.
- A DeepSeek API key (or another Anthropic-Messages-compatible endpoint through
  `DEEPSEEK_BASE_URL`).

## Quick start

From the repository root, edit `docker-compose.yml`: fill in
`DEEPSEEK_API_KEY`, add the NAS IP to `DSH_TRUSTED_HOST`, and set `PUID`/`PGID`
to the share owner's IDs. Environment variables, ports and paths are all
configured directly in this file; no `.env` is needed. Do not commit real keys.

```sh
docker compose up -d --build
docker compose logs ds-superagent
```

This builds the local image without pulling a published product image. The root
Compose file publishes host port **13080**, and stores data and workspace files
in `docker/data` and `docker/workspace`.

The log prints a line like `dsh web: http://127.0.0.1:3080/?token=… (LAN:
http://172.x.x.x:3080/?token=…)`. Take the token from it and open
`http://<NAS IP>:13080/?token=…` once in your browser: the token sets a signed
cookie (valid 30 days, bound to that authority), after which
`http://<NAS IP>:13080/` opens the UI directly. The printed port is the container's;
use the host port from `ports:` when opening it. The first time the product opens, configure a model in DSH settings;
Main, Router and Worker share the one product profile and business store.

An alternative for users who prefer `.env` is still available in `docker/`:

```sh
cd docker
cp .env.example .env
# Edit .env: DEEPSEEK_API_KEY, DSH_TRUSTED_HOST, PUID/PGID.
docker compose up -d --build
```

That file publishes host port **3080** by default. Choose one deployment
method; do not run both against the same data directory.

## Permissions

The container is the only sandbox. DSH's own kernel sandbox (bubblewrap /
Landlock) does not run inside Docker's default seccomp profile or on most NAS
kernels, so the image offers exactly one permission preset, **Full access**:
every Agent command runs without asking. Only mount folders that Main and Workers may change
into `/workspace`, and run the container with `PUID`/`PGID` of the share owner
so file ownership stays right.

The Web service runs as the remapped node user, with its working directory
and initial local Environment at `/workspace`. At startup the entrypoint supplies
the other top-level container directories (including `/data`, `/opt` and `/tmp`) to
the Host's protected-path check. It checks real paths when registering and
reopening working directories, including symlink targets. Mount project shares
under `/workspace`. The entrypoint merges additional absolute paths supplied
as a JSON array in `DS_SUPERAGENT_PROTECTED_PATHS`. Startup stops if the combined
list exceeds 16 roots. Selecting a parent of a protected directory also fails.
This check governs directory selection. Shell commands
run with the service user's actual access to the mounted files and state.

## Network

`dsh web` refuses wildcard addresses and requires one concrete IPv4 or IPv6
interface address. The entrypoint defaults `DSH_HOST=auto`, selecting the
container's first non-loopback address (or loopback in an isolated test
container), and writes that address into a config overlay. Inside a container
the publish rule is the real boundary, and the trust fence below still applies. The UI checks
the `Host` header of every `/api` request: loopback is always trusted, and
every other name or IP you open it at must be listed in `DSH_TRUSTED_HOST`
(no port — a bare entry trusts it on any port), or the API answers 403.
`DSH_HOST=127.0.0.1` narrows the bind to loopback (e.g. a reverse proxy in the
same network namespace); published ports then no longer reach it. `DSH_HOST`
also accepts another concrete interface address.

Alternatives:

- **Host network**: set `network_mode: host` in `compose.yml` and drop `ports:`.
  The server then binds the NAS's interfaces directly on `DSH_LISTEN_PORT`
  (default 3080); `DSH_HOST=127.0.0.1` narrows it to loopback again.
- **Reverse proxy / HTTPS**: the proxy must preserve the browser-visible
  `Host` header and forward WebSocket upgrades; add the public host name to
  `DSH_TRUSTED_HOST`. The printed login URL is the container's — replace its
  host with the public one when logging in the first time.

**HTTPS is recommended, not required.** The UI works over plain
`http://<LAN IP>` on this dsh release, but the page is not a secure context
there: API keys and secret values you type cross the LAN in clear text. Put a
reverse proxy in front for regular use.

## Environment variables

In the root `docker-compose.yml`, edit container variables under `environment`,
the published port under `ports`, and host directories under `volumes`.
The alternative `docker/compose.yml` reads these settings from `.env`;
see `docker/.env.example` for its full list. The main variables are:

| Variable | Purpose |
|---|---|
| `DEEPSEEK_API_KEY` | API key for the model endpoint |
| `DEEPSEEK_BASE_URL` | Override the endpoint (Anthropic-Messages-compatible) |
| `DSH_TRUSTED_HOST` | Comma-separated host names / IPs the UI answers to |
| `DSH_PORT` | Alternative `.env` deployment's host port (default 3080); edit `ports` directly in the root Compose file |
| `DSH_HOST` | Concrete bind address; `auto` selects the first interface. Only relevant with `network_mode: host` |
| `DSH_LISTEN_PORT` | Listen port inside the container (default 3080); only relevant with `network_mode: host` |
| `PUID` / `PGID` | User/group the server runs as and new files belong to |
| `DSH_TELEMETRY_DISABLED` | `1` turns off dsh's anonymous telemetry |

Extra `dsh` CLI flags can be appended to the container command.

## Custom model endpoint

For an OpenAI-compatible relay (or another provider DSH speaks), create
`DATA_DIR/cordis.patch.yml` before the first start — DSH's home-level patch
layer, applied after the profile's own — with an `llm-pi-ai` provider and an
`agent-default-model` row, and pass the key as an env var:

```yaml
- id: llm-pi-ai
  config:
    providers:
      relay:
        apiKeyEnv: RELAY_API_KEY
        api: openai-completions          # or openai-responses / anthropic-messages
        baseURL: http://host.docker.internal:3425/v1
        models:
          - id: my-model
            contextWindow: 131072
            maxTokens: 8192
# Role routes start on the configured DSH models;
# point it at the relay too, or they start on deepseek-official without a key.
- id: agent-default-model
  config:
    provider: relay
    model: my-model
```

Add `RELAY_API_KEY` under `environment` in the root Compose file, or to `.env`
for the alternative deployment. The alternative is Settings → Models in the
UI, which writes the same config.

## Data

- `/data` (`DATA_DIR`) is the product `DSH_HOME`: business state under `core/`, native Sessions, profile data and credentials,
  profiles, settings and the login cookie key (`.credentials.yaml`).
- `/workspace` (`WORKSPACE_DIR`) is the directory Main and Workers use by default.

A rebuild reuses the persisted data and workspace. Keep their container
destinations `/data` and `/workspace` unchanged when you rebuild or move the
host directories; the product records those destinations, not the host paths.
An existing `/data/profiles/web` from a pre-R5 image does not contain
`ds-superagent`; the entrypoint refuses to start and asks for a new or archived
`DATA_DIR` instead of silently running the removed legacy team runtime.

**Backup**: stop the container, then copy both `DATA_DIR` and `WORKSPACE_DIR`.
Restore by putting both folders back and starting again.

After profile preflight, entries in `/data` with a different owner or group are assigned
to `PUID`/`PGID`, including existing profiles and restored files. This scans the
data directory, so large histories can take longer to start. It does not follow
symbolic links or descend into other filesystems. A populated `/workspace` keeps
its ownership; if you change `PUID`/`PGID`, grant the new user access to that
share on the host.

## Updating

```sh
docker compose build   # or: docker build -f docker/Dockerfile -t ds-superagent:local .
docker compose up -d
```

Stop the old Host and back up both volumes before changing images. The build
uses `dsh plugin --profile web add` to install the product. The entrypoint
seeds only the Web profile on first use. A preconfigured home patch or `.env`
can already exist. Existing business data with a missing Web profile requires
recovery before startup.

On each start the entrypoint checks `dsh --version` against the product peer
and compares the resolved package, Host files, client export and lockfile
with the installation built into the image. The `entrypoint: Web profile`
log records the DSH and product versions and SHA-256 digests. This identifies
same-version rebuilds too. The default DSH pin is `0.3.0-rc.1`. Keep the
`DSH_VERSION` build argument aligned with the package peers.

A changed or incomplete installation is staged offline in
`/data/.ds-superagent-upgrade-*`. The replacement keeps profile overrides,
settings and bundle order. The entrypoint verifies the candidate before
switching and saves the original profile as `previous` alongside
`versions.json`. Allow space for both installations. A disabled product
bundle, a damaged profile manifest or additional plugin dependencies that
would be lost stop the upgrade. Use the previous image to re-enable the
product or migrate additional plugins before retrying.

If the switch fails, the entrypoint attempts to restore the previous profile.
If startup was interrupted, stop the Host and inspect the reported upgrade
directory. If `profiles/web` is absent, move its matching `previous` back into
place. For a rollback after the new Host has run, restore both volumes from
the same backup and start the corresponding image. After verifying the new
Host and backup, the operator can remove obsolete upgrade directories.

## Prebuilt image

The Docker release workflow builds and tests a public release, then publishes
the image to GHCR under its release tag and `sha-<full commit SHA>`. The newest
release also receives `latest`.

Save this as `compose.yml` in the directory you want to deploy from. Fill in
the API key and your NAS host names before starting it. Running these commands
from the repository root would use the local root Compose file instead.

```yaml
services:
  ds-superagent:
    image: ghcr.io/icefireicer/ds-superagent:latest
    ports:
      - "13080:3080"
    environment:
      DEEPSEEK_API_KEY: ""
      PUID: "1000"
      PGID: "1000"
      DSH_TRUSTED_HOST: "localhost,127.0.0.1"
    volumes:
      - ./data:/data
      - ./workspace:/workspace
    extra_hosts:
      - "host.docker.internal:host-gateway"
    restart: unless-stopped
    stop_grace_period: 15s
```

```sh
docker compose pull
docker compose up -d
```

The root `docker-compose.yml` and `docker/compose.yml` still build the local
image. Use one Host per data directory. The same profile upgrade checks apply.

## Limits

- No desktop browser resource bridge: that exists in dsh Desktop and the
  desktop app only.
- Over plain http, API keys and secret values you type cross the network in
  clear text — use HTTPS off-box (see [Network](#network)).
- Full access is the only permission mode: an Agent can change everything the
  container can see.

## Testing

On a Linux Actions runner with Node 24, Chrome and ChromeDriver on PATH, run
`node docker/test.mjs ds-superagent:test` after building that image from the
same checkout. The Docker release workflow invokes this script. To verify
an upgrade, pass the published image as a second argument, for example
`ghcr.io/icefireicer/ds-superagent:v1.8.2`. The script boots it with a fresh
volume, then checks the original conversation and both Session identities
on the candidate image across two starts.

The test uses disposable volumes and a private Docker bridge for the Web
Host and repository mock model. Chrome opens the product directly and via a
loopback HTTP and WebSocket proxy. The test reconnects from the same browser,
records any required sign-in after a container replacement, checks the client served in the DSH module graph,
reads native Main events and checks work, questions and local result attempts
through `/api/product`. The original Worker generation stays addressable via
`observe-read`. The suite simulates previous and same-version packages on the
populated volume, failed activation, missing installation and legacy data.
Separate network-disabled boots check ownership and restored files.

Record the image SHA, version lines and reconnect results with the run.
Record the original image tag for upgrade checks. TLS termination and
production reverse proxies require separate deployment evidence.
