# mcpanel

A self-hosted Minecraft server panel: one web UI, one agent per Docker host.
Built for a small number of servers shared with friends.

## How it fits together

```
browser ──WS──▶ panel (web UI + API) ──WS──▶ agent ──▶ minecraft containers
```

The panel never touches the Docker socket. The agent dials **out** to the panel,
so the agent needs no inbound port and the panel can be exposed without handing
its process root-equivalent Docker access.

**Multiple agents** are supported. Each agent has a persistent id (generated on
first run into `$MCPANEL_STATE_DIR/agent-id`, or set with `MCPANEL_AGENT_ID`),
registers the servers it owns, and the panel routes every command and request to
that owner. There is no "only one agent connected" fallback. With several agents
connected, the create form asks which agent should host the new server, and the
API requires an `agentId`. The sidebar and toolbar show each server's owning
agent, flagging `⚠` when two agents claim the same id. If two agents claim the same
server id, `/healthz` lists it under `duplicates` and routing to it is refused
rather than guessed.

## Requirements

- Node 22+ and pnpm
- Docker on the agent host
- Your user in the `docker` group (`sudo usermod -aG docker "$USER"`, then log out and back in)

## Quick start

One command, one machine:

```bash
pnpm install
pnpm dev
```

That starts the panel, the agent and the web UI together, and prints the URL and
credentials:

```
  web UI     http://127.0.0.1:5173
  panel API  http://127.0.0.1:8080
  sign in    admin / <generated>
```

On first run it creates `.env` (mode `0600`) with a random agent token, session
secret and admin password. Keep that file; changing the session secret signs
everyone out, and changing the token disconnects the agent. Ctrl-C stops all
three processes.

### Running it for real

```bash
pnpm start
```

Builds the web UI, then runs the panel serving it plus the agent, all on
`http://127.0.0.1:8080`. No separate web server and no second machine.

### Accessing from another device

The panel binds `127.0.0.1` by default. To reach it from your laptop, set
`MCPANEL_HOST=0.0.0.0` in `.env` and port-forward 8080. Put TLS in front of it
before exposing it beyond a trusted network, since the session cookie is the
only thing protecting the panel.

### Manual setup (three processes)

If you would rather run each piece yourself:

```bash
# two secrets
export MCPANEL_TOKEN=$(openssl rand -hex 32)
export MCPANEL_SESSION_SECRET=$(openssl rand -hex 32)

# panel
cd packages/panel
MCPANEL_AGENT_TOKEN="$MCPANEL_TOKEN" \
MCPANEL_SESSION_SECRET="$MCPANEL_SESSION_SECRET" \
MCPANEL_ADMIN_PASSWORD='pick something' \
pnpm dev

# agent (same machine)
cd packages/agent
MCPANEL_PANEL_URL=http://127.0.0.1:8080 MCPANEL_TOKEN="$MCPANEL_TOKEN" \
  MCPANEL_DATA_ROOT=$HOME/mcpanel-data pnpm dev

# web UI
cd packages/web
MCPANEL_PANEL_URL=http://127.0.0.1:8080 pnpm dev
```

## Configuration

### Agent

| Variable | Default | Meaning |
|---|---|---|
| `MCPANEL_PANEL_URL` | required | Panel base URL |
| `MCPANEL_TOKEN` | required | Shared secret (min 16 chars) |
| `MCPANEL_DOCKER_SOCKET` | `/var/run/docker.sock` | Docker socket path |
| `MCPANEL_CONTAINER_PREFIX` | `mc-` | Only containers with this prefix are managed |
| `MCPANEL_DATA_ROOT` | `/srv/mcpanel` | Where per-server data lives |
| `MCPANEL_STATE_DIR` | sibling of data root | JSON store and backups |
| `MCPANEL_LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |

### Panel

| Variable | Default | Meaning |
|---|---|---|
| `MCPANEL_AGENT_TOKEN` | required | Must match the agent's token |
| `MCPANEL_HOST` | `127.0.0.1` | Bind address |
| `MCPANEL_PORT` | `8080` | Bind port |
| `MCPANEL_SESSION_SECRET` | required | Signs session cookies (min 32 chars) |
| `MCPANEL_STATE_DIR` | `./state` | User store location |
| `MCPANEL_ADMIN_USER` | `admin` | Bootstrap user, created only when no users exist |
| `MCPANEL_ADMIN_PASSWORD` | none | Bootstrap password; without it nobody can sign in |
| `MCPANEL_SECURE_COOKIES` | `false` | Set true when serving over HTTPS |
| `MCPANEL_TRUST_PROXY` | `false` | Trust `X-Forwarded-For` (only behind your own proxy) |
| `MCPANEL_THROTTLE_MAX_FAILURES` | `5` | Failed logins before lockout |
| `MCPANEL_THROTTLE_WINDOW_MS` | `900000` | Failure memory window (15 min) |
| `MCPANEL_THROTTLE_BASE_LOCKOUT_MS` | `60000` | First lockout (60s), doubles each failure |
| `MCPANEL_THROTTLE_MAX_LOCKOUT_MS` | `3600000` | Lockout ceiling (1 hour) |
| `MCPANEL_LOG_LEVEL` | `info` | Log level |

## Authentication

Credentials are argon2id hashes in `$MCPANEL_STATE_DIR/users.json`. Sessions are
HMAC-signed cookies (`httpOnly`, `sameSite=lax`, 7 days) so no session table is
needed and restarts do not sign everyone out.

The first user comes from `MCPANEL_ADMIN_PASSWORD` on first boot. Change it after
signing in, either from the "password" link in the sidebar or offline:

```bash
pnpm --filter @mcpanel/panel reset-password <username> [new-password]
```

With no password argument a random one is generated and printed. Use this when
nobody can sign in; deleting the store is no longer necessary. Every `/api` route requires a session, and the browser WebSocket
upgrade is rejected without one. The agent socket authenticates separately with
`MCPANEL_AGENT_TOKEN`.

Failed logins are throttled per client IP **and** per username. After
`MCPANEL_THROTTLE_MAX_FAILURES` failures the account is locked out for
`MCPANEL_THROTTLE_BASE_LOCKOUT_MS`, doubling on each further failure up to a
ceiling. Throttled attempts get `429` with a `Retry-After` header, even when the
password is correct. A successful login clears the counters.

Counters live in memory, so they reset when the panel restarts. If you run behind
a reverse proxy, set `MCPANEL_TRUST_PROXY=true` so the limiter sees real client
addresses instead of the proxy's.

## What works

- **Multi-agent** — persistent agent ids, per-agent routing, agent picker, and
  the owning agent shown per server
- **Auth** — argon2id login, signed-cookie sessions, guarded API and WebSocket
- **Roles** — `admin` mutates, `viewer` reads; admin-only user management
- **Throttling** — failed logins limited per IP and per username, with lockout
- **Lifecycle** — create, start, stop, restart, delete; status tracked by polling
- **Installers** — Vanilla, Paper, Fabric, Quilt, Forge, NeoForge via the `itzg` image
- **Versions** — lists come from each project's own API; the Java runtime (8, 17,
  21 or 25) is chosen from Mojang's requirement for that version
- **Console** — live output over WebSocket, command input, 500-line backlog per server
- **Overview** — totals for CPU, memory, disk and players across every machine,
  with servers grouped by the machine that runs them
- **Dashboard** — per server: players, TPS and tick time over one RCON connection,
  plus CPU, RAM, disk, network and uptime, sampled every 5s
- **Files** — browse, edit, upload and delete within a server's data directory
- **Mods/plugins** — search Modrinth and install into `mods/` or `plugins/`
- **Schedules** — recurring backups and restarts on a fixed interval
- **Backups** — tar.gz archives, restore, retention pruning, `save-off`/`flush` when running
- **Persistence** — server specs survive restarts in a JSON store

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | Liveness, agent/browser counts, servers, `agentIds`, `locations`, `duplicates` (public) |
| POST | `/api/auth/login` | Sign in (`username`, `password`) |
| POST | `/api/auth/logout` | Sign out |
| GET | `/api/auth/me` | Current user, or 401 |
| POST | `/api/auth/password` | Change password (`currentPassword`, `newPassword`) |
| GET | `/api/users` | List users (admin) |
| POST | `/api/users` | Create a user (admin) |
| PATCH | `/api/users/:id` | Change a role (admin) |
| DELETE | `/api/users/:id` | Delete a user (admin) |
| GET | `/api/versions?type=` | Versions a server type can run |
| POST | `/api/servers` | Create (`id`, `type`, `version`, `memoryMb`, `cpus`, `port`) |
| POST | `/api/servers/:id/start` | Start |
| POST | `/api/servers/:id/stop` | Stop |
| POST | `/api/servers/:id/restart` | Restart |
| POST | `/api/servers/:id/delete` | Delete container and record |
| GET | `/api/servers/:id/files?path=` | List a directory |
| GET | `/api/servers/:id/files/read?path=` | Read a file |
| PUT | `/api/servers/:id/files` | Write (`path`, `content`) |
| DELETE | `/api/servers/:id/files?path=` | Delete a file or directory |
| GET | `/api/servers/:id/schedules` | List schedules |
| POST | `/api/servers/:id/schedules` | Add one (`task`, `everyMinutes`) |
| DELETE | `/api/servers/:id/schedules/:sid` | Delete a schedule |
| GET | `/api/servers/:id/mods?q=` | Search Modrinth for mods/plugins |
| POST | `/api/servers/:id/mods` | Install newest compatible version (`slug`) |
| GET | `/api/servers/:id/backups` | List backups |
| POST | `/api/servers/:id/backups` | Create a backup |
| POST | `/api/servers/:id/backups/:bid/restore` | Restore |
| POST | `/api/servers/:id/backups/:bid/delete` | Delete |

## Tests

```bash
./run-tests.sh
```

Runs typechecks plus every suite. Docker suites re-exec under `newgrp docker`
because group changes do not reach an already-running shell.

Some suites boot a real Minecraft server and take several minutes.

## Roles

Two roles exist. `admin` can do everything; `viewer` can sign in, read the
console, list files and browse mods, but every mutating route returns `403`:
creating or deleting servers, writing or deleting files, creating backups,
restoring backups, installing mods, and managing schedules or users.

The role is carried inside the signed session cookie, so gating needs no store
read. Changing a role takes effect on that user's **next login**; an existing
session keeps its old role until it expires.

The last admin cannot be demoted or deleted, and you cannot delete your own
account — both refuse with `400` so the panel cannot lock itself out of user
management.

## Known limits

- **Sessions are stateless.** Changing a password does not revoke sessions already
  open in other browsers, and a role change applies at next login. Both persist
  until the cookie expires (7 days).
- **Secret files are owner-only.** `mcpanel.json` (RCON passwords) and `users.json`
  (argon2 hashes) are written `0600`, and any pre-existing file is tightened on
  load. They are excluded from backup archives by name.
- **Login throttling is per-process and in-memory.** It resets on restart and does
  not coordinate across multiple panel instances. Console commands are not
  rate-limited.
- **Server files are a plain folder**, `$MCPANEL_DATA_ROOT/<id>`, mounted into
  the container. Deleting a server keeps the folder. The file browser refuses
  symlinks. If the agent runs in a container, set `MCPANEL_HOST_DATA_ROOT` to the
  folder's path on the Docker host.
- **Container memory** is the Java heap plus 25% (at least 1 GB).
- **RCON is reachable only from the agent host.** Each server gets its own random
  RCON password, generated at create time and stored in the server record. The
  agent derives the host port and assumes RCON is at `127.0.0.1:<derived port>`, so
  metrics work on the host but not across a network boundary.
- **`itzg` image is pulled on first create** (~1.3 GB) and blocks that request.
- **Schedules use a fixed interval** (5 minutes to 7 days), not cron expressions.
  A panel that was down advances to the next future run instead of replaying a
  backlog, and a restart is skipped when the server is not running.
- **Mod/plugin installs use the newest compatible version.** Modrinth picks it by
  loader and game version; there is no version picker, and dependencies are not
  resolved automatically.
