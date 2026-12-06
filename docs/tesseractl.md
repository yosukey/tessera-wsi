# tesseractl — settings, updates and maintenance from the terminal

`tesseractl` is an interactive tool for running a Tessera server. With it you
can change the server's settings, check its health, install an update and do
routine maintenance, all without editing `/etc/wsi/wsi.env` by hand or
remembering which service a change needs to restart.

```bash
sudo tesseractl
```

`install.sh` installs the `tesseractl` command (`/usr/local/bin/tesseractl`).
It runs `infra/tesseractl.sh` from the clone you installed from (`~/wsi`). On
a server installed before the command existed, run it from the clone:

```bash
cd ~/wsi && sudo bash infra/tesseractl.sh
```

Everything works with numbers and letters followed by Enter. There are no
arrow keys, so it works the same over SSH, in any terminal, and when you copy
a screen into a support request. On every screen, `b` (or just Enter) goes
back and `q` leaves.

**Contents**

- [The main menu](#the-main-menu)
- [Settings](#settings)
  - [Groups and categories](#groups-and-categories)
  - [Tiers: Basic, Advanced, Expert, Protected](#tiers-basic-advanced-expert-protected)
  - [Flags](#flags)
  - [Changing a setting](#changing-a-setting)
  - [Review & apply](#review--apply)
  - [Undo](#undo)
  - [Protected settings](#protected-settings)
  - [Optional features: LAN-direct, Cloudflare Access, Break-glass](#optional-features-lan-direct-cloudflare-access-break-glass)
  - [Settings kept outside wsi.env](#settings-kept-outside-wsienv)
  - [All groups](#all-groups)
- [Status & checks](#status--checks)
- [Update](#update)
- [Maintenance](#maintenance)
- [Optional tools](#optional-tools)
- [Command line](#command-line)
- [How it works, and what it changes](#how-it-works-and-what-it-changes)
- [Adding a setting (developers)](#adding-a-setting-developers)

## The main menu

```text
tesseractl  Tessera v0.9.4 on wsi.example.org
--------------------------------------------------------------------------------
 Services   wsi-app running    wsi-sync running    nginx running
 Version    v0.9.4   v0.9.5 available
 Disk       /var/lib/wsi   412 GiB free of 1.8 TiB
 Live       38 open live-sync connections
 Attention  ! 2 items need attention (see Status & checks)
--------------------------------------------------------------------------------

   1  Status & checks      Service health, version, setting problems
   2  Settings             Change server settings
   3  Update               Install v0.9.5
   4  Maintenance          Tile cache, restarts, logs, undo
   5  Optional tools       Security updates, fail2ban, disk health

   q  Quit
```

The block at the top is a quick health check. **Live** counts open
connections to the live-sync service: presenters, viewers following them, and
index pages watching for sessions. A count above zero means people are
connected right now. Settings changes and updates are meant to be made
outside class time. If one has to be made during a class, it is still
applied at once, and the people in a live session reconnect after the
restart.

## Settings

### Groups and categories

Settings are shown in **groups**. Each group is the set of settings that work
together for one purpose: for example, *Workers & memory* holds the worker
count and every value the slide memory cache is calculated from. A group is
edited, checked and applied as a unit. Groups are sorted into eight
categories: Site & Access, Sign-in & Security, Slides & Tours, Server
Performance, Analytics & Logs, Live Sync, Backup & Restore, and System.

Each group's screen starts with what the group is for. It also shows any
problem the group has, a computed result where one exists (for example
"6 workers x 4 GiB slide cache"), and the related groups (`g1`, `g2`, ... to
jump to one). Where the admin dashboard holds a related setting, the screen
names the dashboard page.

### Tiers: Basic, Advanced, Expert, Protected

Each setting also has a **tier**, which says how often it needs touching:

| Tier | Meaning | Shown |
|---|---|---|
| **Basic** | What most servers set once: public address, upload limit, workers, session length | bold |
| Advanced | Optional features and limits some sites change | plain |
| Expert | Fine tuning; the defaults suit almost every server | dim |
| Protected | Keys, dangerous switches, and values other parts of the system depend on | yellow, with a warning |

The settings list starts in the **Basic** view. `d` shows Advanced groups as
well, `x` adds Expert, `a` shows everything, and `f` goes back to Basic. The
tier is always written out next to the group, so the colours are only a help.
A group or setting that has a problem, or that you have changed but not yet
applied, is always shown, whatever the view.

### Flags

| Flag | Meaning |
|---|---|
| `*` | Changed from the default |
| `!` | Needs attention: an invalid value, a missing key, a dangerous switch that is on, or settings that contradict each other |
| `->` | Changed in this session and not applied yet |

### Changing a setting

Open a group by its number, then a setting by its number. The screen shows
the current value, the default, the `wsi.env` key and what applying it will
restart. Type the new value in the form you would say it:

| Kind | Examples |
|---|---|
| Sizes | `32G`, `500M`, `1.5 GiB`, or a plain byte count |
| Durations | `90m`, `2h`, `1h30m`, `45s`, or a plain number of seconds |
| On/off | `on`, `off`, `yes`, `no`, or the number of the choice |
| Lists | `.svs, .ndpi`; for file types, `+.mrxs` or `-.vsi` adds or removes one |

`default` puts the setting back to its default, and an empty answer cancels.
A value that cannot be used is refused on the spot, with the reason, before
anything is saved. After a change you see it as `old -> new`. If you keep it,
it becomes a **pending** change; nothing on the server changes yet.

*Workers & memory* has a guided editor for the worker count (Auto, a fixed
number, or a percentage of the CPU cores). It shows the worker count and
slide cache per worker that the server would use, before and after, worked
out the same way the service does at start (`infra/systemd/wsi-calc.sh`).

Some groups offer **presets** (`p`):

- *Workers & memory*: Dedicated server or Shared server.
- *Session lifetime*: Class (90 min), Long lab (3 h) or No limit.

`r` resets every non-protected setting in a group to its default.

### Review & apply

All pending changes are applied together from **Review & apply** (`s` in the
settings list or a group). The screen lists each change with its before and
after values, then **what will happen**, step by step, before you confirm:

```text
tesseractl > Review & apply                                            3 changes
--------------------------------------------------------------------------------
 Group              Setting                    Before         After
 Slide uploads      Max slide upload size      16 GiB         32 GiB
 Workers & memory   Worker processes           Auto           6
 Session lifetime   Max session length         3 h            2 h
--------------------------------------------------------------------------------
 What will happen
   1  Back up wsi.env      to /etc/wsi/backups/
   2  Write changes        3 settings to /etc/wsi/wsi.env
   3  Run install.sh       rebuild pages, nginx config, restart (minutes)

 If a step fails, the previous wsi.env is put back and the services restarted.
--------------------------------------------------------------------------------
 [y] apply now  [e] edit  [d] discard changes  [b] back
```

Only the steps the changes need are listed, and each step appears once:

- **Back up wsi.env**: a copy goes to `/etc/wsi/backups/wsi.env.<date>-<time>`
  (0600; the newest 20 are kept).
- **Tile cache size / Web access log**: these are nginx settings. They are
  checked with `nginx -t` before nginx is reloaded, and put back by
  themselves if nginx rejects them. If that happens, nothing else is applied.
- **Write changes**: every change is written to `/etc/wsi/wsi.env` in one
  atomic replace.
- **Restart wsi-app** (a few seconds) and/or **Restart wsi-sync** (ends live
  sessions), each followed by a **health check**.
- **Run install.sh**: some values are built into the web pages or the nginx
  config: the public address, the LAN-direct host, and a raised upload or
  attachment limit (nginx's own body limit). For these, `install.sh` runs
  again on the release that is already installed. It rebuilds what is needed
  and restarts and health-checks both services itself. This takes a few
  minutes.

If a restart or health check fails, the previous `wsi.env` is put back and
the same services are restarted (or `install.sh` re-run). The result tells
you whether the server came back on the previous settings. Your pending
changes are kept, so you can correct one and apply again.

### Undo

**Maintenance > Undo the last settings change** (or `sudo tesseractl config
undo`) puts back the newest backup in `/etc/wsi/backups`. It shows what will
change and applies it the same way, restarts included.

### Protected settings

Protected settings come in three kinds.

- **Generated keys** (`JWT_SECRET`, `WSI_MFA_KEY`, `ANALYTICS_HASH_SALT`).
  These are never typed or shown; only the last four characters and the
  length appear. They can only be **regenerated**, which makes a new random
  key. The screen says exactly what that breaks (for example, regenerating
  `JWT_SECRET` signs everyone out), and you confirm by typing the key's name.
- **Dangerous switches** (break-glass access, open admin registration).
  Turning one on also needs the key's name typed. While it is on, it is
  shown with `!` everywhere, in red at the top of the settings list, and in
  Status & checks.
- **Read only** (storage locations, restore internals, the initial admin
  account, development switches, the process role, the OS time zone). The
  service units, nginx or `install.sh` depend on these values, so tesseractl
  only shows them. If one has been changed by hand and that breaks things,
  the screen offers to remove the line from `wsi.env`, so the built-in value
  is used again.

### Optional features: LAN-direct, Cloudflare Access, Break-glass

These groups are **features**: each is On or Off, and turning one on walks you
through the settings it needs.

- **LAN-direct route** asks for the LAN-only hostname.
- **Cloudflare Access** asks for the team domain (and checks that its
  signing keys can be fetched), then the Application AUD tag. If the
  LAN-direct route is on, it also offers to share the sign-in between both
  addresses (the cookie domain).
- **Break-glass access** explains what it opens and asks for the key's name
  to be typed.

`o` turns a feature off, removing all of its keys from `wsi.env` together.

### Settings kept outside wsi.env

Two settings in the list live in nginx, not `wsi.env`:

- **Tile cache (disk) > max size** is changed through `infra/nginx-cache.sh
  --set-max-size`. This also scales the keys zone, caps it to RAM, rolls back
  if `nginx -t` fails, and records the size in
  `/etc/wsi/nginx-cache-max-size` so that `install.sh` keeps it across
  updates.
- **Web access log** is `default` or `off`. It is written to
  `/etc/nginx/snippets/wsi-access-log.conf`, which `install.sh` never
  overwrites. A snippet you edited by hand shows as `custom`, and it is
  replaced only if you choose a preset.

### All groups

| Category | Group | Tier | What it holds |
|---|---|---|---|
| Site & Access | Public address | Basic | `WSI_PUBLIC_BASE_URL` |
| Site & Access | LAN-direct route | Advanced | `WSI_LAN_HOST`, `WSI_LAN_PROBE_TIMEOUT_MS` |
| Site & Access | Cloudflare Access | Advanced | `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `WSI_SESSION_COOKIE_DOMAIN` |
| Site & Access | Update check | Basic | `WSI_UPDATE_CHECK`, `WSI_UPDATE_CHECK_REPO` |
| Sign-in & Security | Sign-in sessions | Basic | `JWT_TTL_SECONDS`, `WSI_KNOWN_DEVICE_TTL_SECONDS`, `WSI_DOWNLOAD_TOKEN_TTL_SECONDS`, `JWT_SECRET` |
| Sign-in & Security | Login attack protection | Advanced | `ADMIN_LOGIN_MAX_FAILURES`, `ADMIN_LOGIN_LOCKOUT_SECONDS`, `APP_LOGIN_IP_MAX_FAILURES`, `APP_LOGIN_IP_WINDOW_SECONDS`, `ADMIN_LOGIN_IP_MAX_FAILURES`, `ADMIN_LOGIN_IP_WINDOW_SECONDS`, `REAUTH_IP_MAX_FAILURES`, `REAUTH_IP_WINDOW_SECONDS` |
| Sign-in & Security | Two-factor authentication | Advanced | `WSI_MFA_ISSUER`, `WSI_MFA_LOGIN_TTL_SECONDS`, `WSI_MFA_SETUP_TTL_SECONDS`, `WSI_MFA_KEY` |
| Sign-in & Security | Password hashing | Expert | `WSI_PASSWORD_HASH_ROUNDS` |
| Sign-in & Security | LDAP certificate | Advanced | `LDAP_CA_CERTS_FILE` |
| Sign-in & Security | Break-glass access | Protected | `WSI_BREAKGLASS_NOAUTH`, `WSI_BREAKGLASS_TRUSTED_CIDRS` |
| Sign-in & Security | Initial admin & recovery | Protected | `ADMIN_BOOTSTRAP_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD`, `ALLOW_ADMIN_REGISTER` |
| Slides & Tours | Slide uploads | Basic | `WSI_MAX_UPLOAD_BYTES`, `WSI_ALLOWED_EXTENSIONS`, `WSI_OME_MAX_LOWEST_LEVEL_PIXELS` |
| Slides & Tours | Tour attachments | Advanced | `TOUR_ASSET_MAX_BYTES`, `TOUR_ASSET_ALLOWED_MIME_PREFIXES`, `TOUR_ASSET_MAX_FILES`, `TOUR_ASSET_MAX_TOTAL_BYTES`, `TOUR_ASSET_MIN_FREE_BYTES` |
| Server Performance | Workers & memory | Basic | `UVICORN_WORKERS`, `UVICORN_WORKERS_PERCENT`, `DZI_CACHE_SIZE`, `DZI_CACHE_MAX_BYTES`, `WSI_CACHE_RAM_FRACTION`, `WSI_CACHE_RESERVE_MIN_BYTES`, `WSI_CACHE_FLOOR_BYTES`, `WSI_CACHE_CEIL_BYTES`, `WSI_OME_TILE_CACHE_BYTES` |
| Server Performance | Tile cache (disk) | Basic | tile cache `max_size` |
| Server Performance | Tile image format | Advanced | `DZI_TILE_QUALITY`, `DZI_TILE_SIZE`, `DZI_OVERLAP` |
| Server Performance | Database concurrency | Expert | `WSI_DB_POOL_SIZE`, `WSI_DB_MAX_OVERFLOW`, `WSI_DB_POOL_TIMEOUT_SECONDS`, `WSI_REQUEST_THREADPOOL_TOKENS` |
| Server Performance | Internal caches | Expert | `WSI_SLIDE_META_CACHE_TTL_SECONDS`, `WSI_SLIDE_META_GEN_CHECK_SECONDS`, `WSI_SLIDE_META_CACHE_MAX`, `WSI_SETTINGS_REFRESH_SECONDS` |
| Analytics & Logs | Access analytics | Basic | `WSI_ANALYTICS_TIMEZONE`, `WSI_ANALYTICS_LOG_MAX_AGE_DAYS`, `WSI_ANALYTICS_LOG_MAX_ROWS`, `WSI_ANALYTICS_MAX_DWELL_MS`, `ANALYTICS_HASH_SALT` |
| Analytics & Logs | Audit history | Advanced | `WSI_AUDIT_LOG_MAX_AGE_DAYS`, `WSI_AUDIT_LOG_MAX_ROWS` |
| Analytics & Logs | Error log | Advanced | `WSI_ERROR_LOG_LEVEL`, `WSI_ERROR_LOG_MAX_AGE_DAYS`, `WSI_ERROR_LOG_MAX_ROWS`, `WSI_ERROR_LOG_ENABLED` |
| Analytics & Logs | Web access log | Advanced | nginx access-log snippet |
| Live Sync | Session lifetime | Basic | `WSI_SYNC_MAX_SESSION_AGE_SEC`, `WSI_SYNC_MAX_SESSION_AGE_WARN_SEC`, `WSI_SYNC_PRESENTER_IDLE_SEC`, `WSI_SYNC_PRESENTER_IDLE_WARN_SEC`, `WSI_SYNC_PRESENTER_GRACE_SEC`, `WSI_SYNC_PRESENTER_ABSENT_NOTIFY_DELAY_SEC`, `WSI_SYNC_GC_INTERVAL_SEC` |
| Live Sync | Capacity | Advanced | `WSI_SYNC_FOLLOWERS_PER_ROOM_MAX`, `WSI_SYNC_FOLLOWERS_PER_IP_MAX`, `WSI_SYNC_DISCOVERY_MAX_SUBS_PER_IP`, `WSI_SYNC_MAX_ROOMS`, `WSI_SYNC_DISCOVERY_MAX_SUBS` |
| Live Sync | Viewer identity | Advanced | `WSI_SYNC_REQUIRE_NAME`, `WSI_SYNC_REVERSE_DNS`, `WSI_SYNC_REVERSE_DNS_WORKERS` |
| Live Sync | Re-authentication | Expert | `WSI_SYNC_PRESENTER_REAUTH_SEC`, `WSI_SYNC_VIEWER_REAUTH_SEC`, `WSI_SYNC_PRESENTER_REAUTH_MAX_FAILURES`, `WSI_SYNC_BASIC_AUTH_WORKERS` |
| Live Sync | Connection health | Expert | `WSI_SYNC_HELLO_TIMEOUT_SEC`, `WSI_SYNC_PING_INTERVAL_SEC`, `WSI_SYNC_PING_TIMEOUT_SEC`, `WSI_SYNC_WS_RECV_IDLE_TIMEOUT_SEC`, `WSI_SYNC_WS_SEND_TIMEOUT_SEC`, `WSI_SYNC_OUTBOUND_QUEUE_MAX`, `WSI_SYNC_AUDIENCE_DEBOUNCE_SEC` |
| Live Sync | Flood protection | Expert | `WSI_SYNC_WS_MAX_BYTES`, `WSI_SYNC_INBOUND_FRAME_RATE`, `WSI_SYNC_INBOUND_FRAME_BURST`, `WSI_SYNC_INBOUND_OVERLIMIT_MAX`, `WSI_SYNC_INBOUND_OVERLIMIT_WINDOW_SEC` |
| Backup & Restore | Backup storage & limits | Advanced | `BACKUP_MAX_UPLOAD_BYTES`, `BACKUP_MAX_EXTRACT_BYTES`, `BACKUP_DIR` |
| Backup & Restore | Restore internals | Protected | `RESTORE_REQUEST_PATH`, `RESTORE_RESULT_PATH`, `RESTART_TRIGGER_PATH`, `RESTORE_JOURNAL_PATH`, `RESTORE_RESTART_CMD` |
| System | Storage locations | Protected | `DATABASE_URL`, `DATA_DIR` |
| System | Developer options | Expert | `WSI_API_DOCS`, `WSI_ALLOW_INSECURE_DEFAULTS`, `BACKUP_DEV_INPROCESS_APPLY` |
| System | Reverse proxy trust | Expert | `TRUSTED_PROXIES` |
| System | Process role | Protected | `WSI_PROCESS_ROLE` |
| System | Time zone (OS) | Protected | `TZ` |

## Status & checks

Shows, on one screen:

- **Services**: wsi-app, wsi-sync and nginx, and how long each has been
  running.
- **Version**: the installed release, the latest one, and whether the clone
  has local changes.
- **Storage**: free disk in the data folder, and how full the tile cache is.
- **Settings**: every problem the checks find (`!`), and how many settings
  differ from the default.
- **Backup**: the age of the newest dashboard backup.

The settings checks look at each value and at settings together. They report:

- values the service cannot read (for example `8G` where a byte count is
  expected);
- duplicate keys, and notes written after a value;
- unknown keys (usually a typo);
- missing or short keys;
- dangerous switches that are on;
- half-configured features;
- limits that contradict each other (for example, a cache floor above its
  ceiling, or a warning time longer than half the time it warns about).

`f` opens the group of the first problem.

## Update

Shows the installed and latest release, the first lines of the release notes,
and checks before you start:

- the services are running;
- there is enough free disk;
- the clone has no local changes;
- how old the last backup is (make one in the admin dashboard first).

`u` then runs `infra/update.sh` as it is, with its output on screen. That
covers the tag checkout and verification, the database snapshot,
`install.sh`, the health checks, and the automatic roll-back if anything
fails. The site is down for a few minutes. Your settings in
`/etc/wsi/wsi.env` are kept. Afterwards the updated tesseractl shows the new
status.

## Maintenance

| Item | What it does |
|---|---|
| Tile cache usage | `nginx-cache.sh --status` |
| Clear the tile cache | Deletes the cached tiles; they are made again as people view slides |
| Restart wsi-app / wsi-sync | Restarts and health-checks one service (wsi-sync ends live sessions) |
| Recent logs | The last 60 lines from wsi-app and wsi-sync |
| Test the nginx config | `nginx -t` |
| Undo the last settings change | See [Undo](#undo) |

## Optional tools

Runs `infra/install-ops-tools.sh`, which installs and turns on the optional
host tools:

- automatic security updates, with a 03:00 reboot when one needs it;
- fail2ban for SSH;
- smartmontools for disk health;
- sysstat history;
- goaccess;
- htop, ncdu, jq and tmux.

See QUICKSTART_FOR_UBUNTU.md §5 for details.

## Command line

Everything in the menu can also be done from the command line, for scripts
and for people who prefer it:

```bash
sudo tesseractl status                  # the Status & checks screen
sudo tesseractl status --check          # exit 0 all well, 1 settings need attention,
                                        # 2 a service is not running (for monitoring)
sudo tesseractl status --offline        # without asking GitHub for the latest release
sudo tesseractl config list             # Basic and Advanced settings with their values
sudo tesseractl config list --all       # every setting; --changed: only changed ones
sudo tesseractl config get JWT_TTL_SECONDS
sudo tesseractl config set JWT_TTL_SECONDS 12h      # shows the plan, asks, applies
sudo tesseractl config set WSI_MAX_UPLOAD_BYTES 32G --yes
sudo tesseractl config reset DZI_CACHE_SIZE         # back to the default
sudo tesseractl config undo
sudo tesseractl config open workers_memory          # one group's screen
sudo tesseractl update                  # the Update screen; --yes updates without it
sudo tesseractl maintenance
sudo tesseractl tools
```

`config set` takes values in the same forms as the screens, and checks them
the same way. A generated key cannot be set from the command line. Turning on
a dangerous switch asks for its name to be typed unless `--yes` is given.

`--plain` (or `NO_COLOR=1`) turns colour off. Colour is also off whenever the
output is not a terminal. The text is the same either way.

## How it works, and what it changes

- **What is written to wsi.env.** A key that is already in the file is
  changed in place. A new key is added at the end, under a `# Set by
  tesseractl` heading. Resetting a key comments its line out (`#KEY=value`),
  which makes the service use its default. Comments and the order of the file
  are kept, and a `wsi.env` that is a symlink stays one. The writing is done
  by `infra/lib/envfile_set.py`, the same code `set-workers.sh` and
  `set-cache-size.sh` use.
- **Hand edits still work.** tesseractl reads `wsi.env` the way systemd does,
  and Status & checks points at what a hand edit may have got wrong. The
  older single-purpose scripts (`set-workers.sh`, `set-cache-size.sh`,
  `nginx-cache.sh`) keep working too.
- **Dashboard settings are separate.** Settings in the admin dashboard are
  stored in the database and take effect without a restart. tesseractl
  covers the settings in `wsi.env` and the two nginx settings above, and says
  where a related dashboard setting lives.
- **Runs as root, from your clone.** `infra/tesseractl.sh` checks the tree it
  runs from before running any of it, the same way `install.sh` and
  `set-workers.sh` do. It refuses the deployed copy under `/opt/wsi`, and any
  file that someone other than root or you could have changed. It runs its
  Python with `python3 -I -B`. Run without `sudo` from a terminal, it asks
  `sudo` for you.
- **Requirements.** Python 3.10 or newer (Ubuntu's `python3`; no extra
  packages).

## Adding a setting (developers)

The catalogue of settings is `infra/lib/tesseractl/schema.json`. **A new
environment variable must be added there**, with:

- its group;
- its tier;
- its type (and the limits the app enforces);
- its default, exactly as the code has it;
- a label and one or two sentences of help;
- `apply`: what must restart for it to take effect — `app`, `sync`,
  `install` for values built into the frontend or nginx, `nginx_cache`, or
  `nginx_reload`.

`services/app/tests/test_tesseractl_schema.py` fails when a key the code
reads, a key in `infra/wsi.env.example`, or a key the start scripts read is
missing from the schema. It also fails when a default in the schema differs
from the code's. Checks that look at several settings together are in
`infra/lib/tesseractl/rules.py`.
