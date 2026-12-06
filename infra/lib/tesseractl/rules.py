"""What tesseractl knows about each functional group beyond its keys: the
one-line summary in the settings list, whether an optional feature is on,
the checks that look at several keys together, presets, and the computed
result shown while editing Workers & memory.

``Context`` holds the values in force (``current``) and the changes made in
this session but not applied yet (``pending``); every function here looks at
``ctx.raw()``, i.e. the values as they will be once the changes are applied.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from . import ui
from .envfile import EnvFile
from .host import DEFAULT_ACCESS_LOG, OFF_ACCESS_LOG, Host
from .schema import (Group, Schema, Setting, as_number, display, effective,
                     is_true, validate_raw)


@dataclass
class Problem:
    group: Optional[str]
    key: Optional[str]
    message: str


@dataclass
class Context:
    schema: Schema
    host: Host
    env: EnvFile
    current: dict[str, str]
    pending: dict[str, Optional[str]] = field(default_factory=dict)
    _sizing_cache: dict = field(default_factory=dict, repr=False)

    @classmethod
    def load(cls, schema: Schema, host: Host) -> "Context":
        env = EnvFile.load(str(host.paths.env))
        current = {k: v for k, v in env.values().items() if v != ""}
        current.update(read_host_settings(host))
        return cls(schema, host, env, current)

    def reload(self) -> None:
        fresh = Context.load(self.schema, self.host)
        self.env, self.current = fresh.env, fresh.current
        self.pending.clear()
        self._sizing_cache.clear()

    # values ------------------------------------------------------------------
    def raw(self, key: str) -> Optional[str]:
        """The value as it will be after the pending changes (None: default)."""
        if key in self.pending:
            return self.pending[key]
        return self.current.get(key)

    def eff(self, key: str) -> Optional[str]:
        return effective(self.schema.settings[key], self.raw(key))

    def num(self, key: str) -> Optional[float]:
        return as_number(self.eff(key))

    def is_set(self, key: str) -> bool:
        return self.raw(key) is not None

    def changed_from_default(self, key: str, pending: bool = False) -> bool:
        """'*': the value in force (or after pending changes) is not the default."""
        st = self.schema.settings[key]
        raw = self.raw(key) if pending else self.current.get(key)
        if st.is_host:
            if st.source == "tile_cache":
                # no built-in default: "changed" once an operator has chosen one
                return (pending and self.is_pending_change(key)) \
                    or self.host.paths.tile_cache_size.exists()
            return (raw or "default") != "default"
        if raw is None or st.type == "secret":
            return False
        if st.default is None:
            return True
        return _norm(st, raw) != _norm(st, st.default)

    def is_pending_change(self, key: str) -> bool:
        return key in self.pending and self.pending[key] != self.current.get(key)

    def pending_keys(self) -> list[str]:
        return [k for k in self.pending if self.is_pending_change(k)]

    @property
    def data_dir(self) -> str:
        return self.eff("DATA_DIR") or "/var/lib/wsi"

    def set(self, key: str, raw: Optional[str]) -> None:
        if raw == self.current.get(key):
            self.pending.pop(key, None)
        else:
            self.pending[key] = raw
        self._sizing_cache.clear()

    def discard(self) -> None:
        self.pending.clear()
        self._sizing_cache.clear()


def _norm(st: Setting, raw: str) -> str:
    v = raw.strip()
    if st.type == "bool":
        return "1" if is_true(v) else "0"
    if st.type in ("list", "extensions", "cidr_list"):
        return ",".join(p for p in re.split(r"[\s,]+", v) if p)
    n = as_number(v)
    if n is not None and st.type not in ("string", "host"):
        return repr(float(n))
    return v


# --- host settings (outside wsi.env) ------------------------------------------

def read_host_settings(host: Host) -> dict[str, str]:
    out: dict[str, str] = {}
    size = None
    try:
        size = host.paths.tile_cache_size.read_text().strip() or None
    except OSError:
        pass
    if size is None:
        try:
            m = re.search(r"proxy_cache_path[^;]*?max_size=([0-9]+[kKmMgG]?)",
                          host.paths.nginx_site.read_text(), re.S)
            size = m.group(1) if m else None
        except OSError:
            pass
    if size:
        out["host:tile_cache_max_size"] = size
    out["host:access_log"] = access_log_mode(host.paths.access_log)
    return out


def access_log_mode(path: Path) -> str:
    try:
        text = path.read_text()
    except FileNotFoundError:
        return "default"
    except OSError:
        return "custom"
    body = "".join(ln for ln in text.splitlines(keepends=True)
                   if ln.strip() and not ln.lstrip().startswith("#"))
    if body.strip() == DEFAULT_ACCESS_LOG.strip():
        return "default"
    if body.strip() == OFF_ACCESS_LOG.strip():
        return "off"
    return "custom"


# --- features (On/Off groups) ---------------------------------------------------

def feature_state(ctx: Context, group_id: str) -> str:
    """on | off | incomplete"""
    if group_id == "lan_direct":
        return "on" if ctx.is_set("WSI_LAN_HOST") else "off"
    if group_id == "cf_access":
        a, b = ctx.is_set("CF_ACCESS_TEAM_DOMAIN"), ctx.is_set("CF_ACCESS_AUD")
        return "on" if a and b else ("incomplete" if a or b else "off")
    if group_id == "breakglass":
        return "on" if is_true(ctx.eff("WSI_BREAKGLASS_NOAUTH")) else "off"
    return "on"


def feature_disable_changes(group_id: str) -> dict[str, Optional[str]]:
    return {
        "lan_direct": {"WSI_LAN_HOST": None, "WSI_LAN_PROBE_TIMEOUT_MS": None},
        "cf_access": {"CF_ACCESS_TEAM_DOMAIN": None, "CF_ACCESS_AUD": None,
                      "WSI_SESSION_COOKIE_DOMAIN": None},
        "breakglass": {"WSI_BREAKGLASS_NOAUTH": None},
    }[group_id]


# --- Workers & memory -------------------------------------------------------------

def sizing(ctx: Context) -> tuple[Optional[int], Optional[int]]:
    """(workers, slide cache per worker) after the pending changes."""
    keys = ("UVICORN_WORKERS", "UVICORN_WORKERS_PERCENT", "DZI_CACHE_MAX_BYTES",
            "WSI_CACHE_RAM_FRACTION", "WSI_CACHE_RESERVE_MIN_BYTES",
            "WSI_CACHE_FLOOR_BYTES", "WSI_CACHE_CEIL_BYTES")
    sig = tuple(ctx.raw(k) for k in keys)
    if sig not in ctx._sizing_cache:
        env = {k: v for k, v in zip(keys[3:], sig[3:]) if v is not None}
        ctx._sizing_cache[sig] = ctx.host.sizing(env, sig[0] or "", sig[1] or "", sig[2] or "")
    return ctx._sizing_cache[sig]


def sizing_text(workers: Optional[int], cache: Optional[int]) -> str:
    if workers is None:
        return "unknown"
    w = f"{workers} worker" + ("s" if workers != 1 else "")
    if cache is None:
        return w
    if cache == 0:
        return f"{w}, no slide cache limit"
    return f"{w} x {ui.fmt_bytes(cache)} slide cache"


def workers_mode(ctx: Context) -> str:
    if ctx.is_set("UVICORN_WORKERS"):
        return "fixed"
    if ctx.is_set("UVICORN_WORKERS_PERCENT"):
        return "percent"
    return "auto"


# --- presets -------------------------------------------------------------------------

PRESETS: dict[str, list[tuple[str, dict[str, Optional[str]]]]] = {
    "workers_memory": [
        ("Dedicated server", {"WSI_CACHE_RAM_FRACTION": None}),
        ("Shared server", {"WSI_CACHE_RAM_FRACTION": "50"}),
    ],
    "sync_lifetime": [
        ("Class (90 min)", {"WSI_SYNC_MAX_SESSION_AGE_SEC": None}),
        ("Long lab (3 h)", {"WSI_SYNC_MAX_SESSION_AGE_SEC": "10800"}),
        ("No limit", {"WSI_SYNC_MAX_SESSION_AGE_SEC": "0"}),
    ],
}


def current_preset(ctx: Context, group_id: str) -> Optional[str]:
    for name, changes in PRESETS.get(group_id, []):
        if all(_same(ctx, k, v) for k, v in changes.items()):
            return name
    return "Custom" if group_id in PRESETS else None


def _same(ctx: Context, key: str, raw: Optional[str]) -> bool:
    st = ctx.schema.settings[key]
    a = effective(st, ctx.raw(key))
    b = effective(st, raw)
    if a is None or b is None:
        return a == b
    return _norm(st, a) == _norm(st, b)


# --- one-line summaries ------------------------------------------------------------

def summary(ctx: Context, group: Group) -> str:
    g = group.id
    s = ctx.schema.settings

    def d(key: str) -> str:
        return display(s[key], ctx.raw(key))

    if group.kind == "feature":
        state = feature_state(ctx, g)
        if g == "lan_direct" and state == "on":
            return f"On  {ctx.raw('WSI_LAN_HOST')}"
        if g == "cf_access" and state == "on":
            return f"On  {ctx.raw('CF_ACCESS_TEAM_DOMAIN')}"
        return {"on": "ON" if g == "breakglass" else "On", "off": "Off",
                "incomplete": "Incomplete"}[state]
    if g == "public_address":
        return d("WSI_PUBLIC_BASE_URL")
    if g == "update_check":
        return "On" if is_true(ctx.eff("WSI_UPDATE_CHECK")) else "Off"
    if g == "sessions":
        return f"sign-in lasts {d('JWT_TTL_SECONDS')}"
    if g == "login_protection":
        return f"lock after {ctx.eff('ADMIN_LOGIN_MAX_FAILURES')} failures"
    if g == "two_factor":
        return "key OK" if _secret_ok(ctx, "WSI_MFA_KEY") else "key missing"
    if g == "password_hashing":
        return f"{d('WSI_PASSWORD_HASH_ROUNDS')} rounds"
    if g == "ldap_cert":
        return d("LDAP_CA_CERTS_FILE")
    if g == "initial_admin":
        return "REGISTRATION OPEN" if is_true(ctx.eff("ALLOW_ADMIN_REGISTER")) \
            else "registration closed"
    if g == "slide_uploads":
        return f"up to {d('WSI_MAX_UPLOAD_BYTES')}"
    if g == "tour_attachments":
        return f"up to {d('TOUR_ASSET_MAX_BYTES')} each"
    if g == "workers_memory":
        return sizing_text(*sizing(ctx))
    if g == "tile_cache":
        size = ctx.raw("host:tile_cache_max_size")
        used = ctx.host.tile_cache_used()
        text = size or "as installed"
        return f"{text}, {ui.fmt_bytes(used)} used" if used is not None else text
    if g == "tile_format":
        return f"{ctx.eff('DZI_TILE_SIZE')} px, quality {ctx.eff('DZI_TILE_QUALITY')}"
    if g == "db_concurrency":
        return f"pool {ctx.eff('WSI_DB_POOL_SIZE')}+{ctx.eff('WSI_DB_MAX_OVERFLOW')}"
    if g == "analytics":
        tz = ctx.raw("WSI_ANALYTICS_TIMEZONE") or ctx.host.os_timezone()
        days = ctx.num("WSI_ANALYTICS_LOG_MAX_AGE_DAYS")
        keep = "kept forever" if days == 0 else f"{d('WSI_ANALYTICS_LOG_MAX_AGE_DAYS')}"
        return f"{tz}, {keep}"
    if g == "audit_history":
        return f"kept {d('WSI_AUDIT_LOG_MAX_AGE_DAYS')}"
    if g == "error_log":
        if not is_true(ctx.eff("WSI_ERROR_LOG_ENABLED")):
            return "Off"
        return f"{ctx.eff('WSI_ERROR_LOG_LEVEL')}, kept {d('WSI_ERROR_LOG_MAX_AGE_DAYS')}"
    if g == "access_log":
        return ctx.raw("host:access_log") or "default"
    if g == "sync_lifetime":
        preset = current_preset(ctx, g)
        text = d("WSI_SYNC_MAX_SESSION_AGE_SEC")
        return text if preset in (None, "Custom") else preset
    if g == "sync_capacity":
        return f"{ctx.eff('WSI_SYNC_FOLLOWERS_PER_ROOM_MAX')} viewers per session"
    if g == "sync_identity":
        return "name required" if is_true(ctx.eff("WSI_SYNC_REQUIRE_NAME")) else "name optional"
    if g == "developer":
        return "API docs ON" if is_true(ctx.eff("WSI_API_DOCS")) else "all off"
    if g == "proxy_trust":
        v = ctx.eff("TRUSTED_PROXIES") or ""
        return "loopback only" if _norm(s["TRUSTED_PROXIES"], v) == "127.0.0.1,::1" else v
    if g == "process_role":
        return "IN wsi.env" if ctx.is_set("WSI_PROCESS_ROLE") else "set by the unit"
    if g == "os_timezone":
        return ctx.host.os_timezone()
    changed = [st for st in group.settings if ctx.changed_from_default(st.key, pending=True)]
    if group.id in ("restore_internals", "storage_locations"):
        return "CHANGED" if changed else "default"
    return "default" if not changed else f"{len(changed)} changed"


def _secret_ok(ctx: Context, key: str) -> bool:
    v = ctx.raw(key) or ""
    return len(v) >= ctx.schema.settings[key].min_length


# --- checks across keys ----------------------------------------------------------------

def problems(ctx: Context) -> list[Problem]:
    """Everything that needs attention ('!'), after the pending changes."""
    out: list[Problem] = []
    s = ctx.schema.settings

    def add(group: str, key: Optional[str], msg: str) -> None:
        out.append(Problem(group, key, msg))

    # values that are not usable
    for key, st in s.items():
        if st.is_host:
            continue
        raw = ctx.raw(key)
        if raw is None:
            continue
        if re.search(r"\s#", raw):
            add(st.group, key, f"{key} has a note after its value; systemd keeps it as part of the value")
            continue
        why = validate_raw(st, raw, ctx.data_dir)
        if why:
            add(st.group, key, f"{key}: {why}")
    # secrets
    if not ctx.raw("JWT_SECRET"):
        add("sessions", "JWT_SECRET", "JWT_SECRET is empty: the app refuses to start")
    elif not _secret_ok(ctx, "JWT_SECRET"):
        add("sessions", "JWT_SECRET", "JWT_SECRET is shorter than 32 characters")
    if not _secret_ok(ctx, "WSI_MFA_KEY"):
        add("two_factor", "WSI_MFA_KEY",
            "WSI_MFA_KEY is " + ("empty" if not ctx.raw("WSI_MFA_KEY") else "too short")
            + ": two-factor sign-in cannot be turned on")
    salt = ctx.raw("ANALYTICS_HASH_SALT") or ""
    if 0 < len(salt) < 32:
        add("analytics", "ANALYTICS_HASH_SALT",
            "ANALYTICS_HASH_SALT is shorter than 32 characters and is ignored")
    # dangerous switches
    if is_true(ctx.eff("WSI_BREAKGLASS_NOAUTH")):
        add("breakglass", "WSI_BREAKGLASS_NOAUTH", "Break-glass is ON: LAN HTTP is open without sign-in")
    if is_true(ctx.eff("ALLOW_ADMIN_REGISTER")):
        add("initial_admin", "ALLOW_ADMIN_REGISTER", "Admin registration is open")
    if is_true(ctx.eff("WSI_API_DOCS")):
        add("developer", "WSI_API_DOCS", "API docs are served without sign-in")
    for key in ("WSI_ALLOW_INSECURE_DEFAULTS", "BACKUP_DEV_INPROCESS_APPLY"):
        if is_true(ctx.raw(key)):
            add("developer", key, f"{key} is on: a development-only switch")
    if ctx.is_set("WSI_PROCESS_ROLE"):
        add("process_role", "WSI_PROCESS_ROLE",
            "WSI_PROCESS_ROLE is in wsi.env: both services would start in the same role")
    for key, st in s.items():
        if st.protect == "fixed" and st.default is not None and ctx.is_set(key) \
                and st.type != "secret" and ctx.changed_from_default(key, pending=True):
            add(st.group, key, f"{key} differs from {st.default}, which the units and nginx expect")
    if ctx.raw("RESTORE_RESTART_CMD"):
        add("restore_internals", "RESTORE_RESTART_CMD", "RESTORE_RESTART_CMD is set: restores will not use the restart unit")
    # pairs and dependencies
    state = feature_state(ctx, "cf_access")
    if state == "incomplete":
        missing = "CF_ACCESS_AUD" if ctx.is_set("CF_ACCESS_TEAM_DOMAIN") else "CF_ACCESS_TEAM_DOMAIN"
        add("cf_access", missing, f"Cloudflare Access is half set up: {missing} is missing")
    if ctx.is_set("WSI_SESSION_COOKIE_DOMAIN") and state != "on":
        add("cf_access", "WSI_SESSION_COOKIE_DOMAIN",
            "the shared cookie domain only works with Cloudflare Access on")
    if ctx.is_set("UVICORN_WORKERS") and ctx.is_set("UVICORN_WORKERS_PERCENT"):
        add("workers_memory", "UVICORN_WORKERS_PERCENT",
            "both a worker count and a percentage are set; the count wins")
    floor, ceil = ctx.num("WSI_CACHE_FLOOR_BYTES"), ctx.num("WSI_CACHE_CEIL_BYTES")
    if floor and ceil and floor > ceil:
        add("workers_memory", "WSI_CACHE_FLOOR_BYTES", "the cache floor is above the ceiling")
    threads = ctx.num("WSI_REQUEST_THREADPOOL_TOKENS")
    pool = (ctx.num("WSI_DB_POOL_SIZE") or 0) + (ctx.num("WSI_DB_MAX_OVERFLOW") or 0)
    if threads is not None and pool and threads >= pool:
        add("db_concurrency", "WSI_REQUEST_THREADPOOL_TOKENS",
            "request threads are not below the pool size plus overflow")
    if ctx.num("WSI_SETTINGS_REFRESH_SECONDS") == 0:
        add("internal_caches", "WSI_SETTINGS_REFRESH_SECONDS",
            "settings refresh is off: dashboard changes reach only one worker")
    _half(ctx, add, "WSI_SYNC_MAX_SESSION_AGE_WARN_SEC", "WSI_SYNC_MAX_SESSION_AGE_SEC",
          "the session-end warning is more than half the session length")
    _half(ctx, add, "WSI_SYNC_PRESENTER_IDLE_WARN_SEC", "WSI_SYNC_PRESENTER_IDLE_SEC",
          "the idle warning is more than half the idle limit")
    notify, grace = ctx.num("WSI_SYNC_PRESENTER_ABSENT_NOTIFY_DELAY_SEC"), ctx.num("WSI_SYNC_PRESENTER_GRACE_SEC")
    if notify is not None and grace is not None and notify >= grace:
        add("sync_lifetime", "WSI_SYNC_PRESENTER_ABSENT_NOTIFY_DELAY_SEC",
            "the 'presenter left' notice comes after the reconnect grace has ended")
    recv, ping = ctx.num("WSI_SYNC_WS_RECV_IDLE_TIMEOUT_SEC"), ctx.num("WSI_SYNC_PING_TIMEOUT_SEC")
    if recv is not None and ping is not None and recv <= ping:
        add("sync_health", "WSI_SYNC_WS_RECV_IDLE_TIMEOUT_SEC",
            "the receive idle timeout is not above the ping timeout")
    up, ext = ctx.num("BACKUP_MAX_UPLOAD_BYTES"), ctx.num("BACKUP_MAX_EXTRACT_BYTES")
    if up and ctx.is_set("BACKUP_MAX_EXTRACT_BYTES") and ext is not None and ext < up:
        add("backup_limits", "BACKUP_MAX_EXTRACT_BYTES",
            "the extracted-size limit is below the upload limit")
    exts = (ctx.eff("WSI_ALLOWED_EXTENSIONS") or "").split(",")
    if ".szi" not in [e.strip().lower() for e in exts]:
        add("slide_uploads", "WSI_ALLOWED_EXTENSIONS", ".szi is not allowed: .szi archives cannot be uploaded")
    return out


def _half(ctx: Context, add, warn_key: str, limit_key: str, msg: str) -> None:
    w, lim = ctx.num(warn_key), ctx.num(limit_key)
    if w and lim and w > lim / 2:
        add(ctx.schema.settings[warn_key].group, warn_key, msg)


def problems_by_group(ctx: Context) -> dict[str, list[Problem]]:
    out: dict[str, list[Problem]] = {}
    for p in problems(ctx):
        out.setdefault(p.group or "", []).append(p)
    return out


def problem_keys(ctx: Context) -> set[str]:
    return {p.key for p in problems(ctx) if p.key}
