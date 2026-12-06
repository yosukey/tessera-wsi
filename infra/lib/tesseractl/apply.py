"""Turning the pending changes into what the server runs.

``build_plan`` lists the steps the changes need -- only those, each once --
and the review screen shows that list before anything happens. ``execute``
runs it in this order:

1. back up /etc/wsi/wsi.env (to /etc/wsi/backups, newest 20 kept);
2. the settings kept in nginx (tile cache size, access log), each checked
   with ``nginx -t`` and put back by itself when nginx rejects it;
3. write every wsi.env change in one atomic replace;
4. either re-run install.sh (for values built into the web pages or the
   nginx config; it restarts and health-checks both services itself), or
   restart just the services the changes need, then health-check them.

When step 3 or 4 fails, the backup is put back and the same services are
restarted (or install.sh re-run), so the server ends up on the previous
settings -- and the result says so.
"""
from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import envfile_set  # infra/lib/envfile_set.py, shared with set-workers.sh

from . import nginx, ui
from .envfile import EnvFile
from .host import APP_HEALTH, SYNC_HEALTH
from .rules import Context, read_host_settings
from .schema import Setting, as_number, display, effective

TOOL = "tesseractl"
HEADING = "Set by tesseractl"
KEEP_BACKUPS = 20
APP_TIMEOUT = 60
SYNC_TIMEOUT = 30


@dataclass
class Change:
    setting: Setting
    old: Optional[str]          # raw value in force now (None: default)
    new: Optional[str]          # raw value after (None: back to default)

    @property
    def key(self) -> str:
        return self.setting.key

    def old_text(self) -> str:
        return display(self.setting, self.old)

    def new_text(self) -> str:
        return display(self.setting, self.new)

    def raised(self) -> bool:
        a = as_number(effective(self.setting, self.old))
        b = as_number(effective(self.setting, self.new))
        return a is not None and b is not None and b > a


@dataclass
class Step:
    id: str
    title: str
    detail: str = ""


@dataclass
class Plan:
    changes: list[Change]
    steps: list[Step]
    restarts_sync: bool = False
    env_lines: Optional[list[str]] = None   # undo: the file to put back verbatim

    @property
    def empty(self) -> bool:
        return not self.changes


@dataclass
class Outcome:
    ok: bool
    lines: list[str] = field(default_factory=list)
    rolled_back: bool = False
    backup: Optional[Path] = None


def pending_changes(ctx: Context) -> list[Change]:
    out = []
    for key in ctx.pending_keys():
        st = ctx.schema.settings[key]
        out.append(Change(st, ctx.current.get(key), ctx.pending[key]))
    order = {k: i for i, k in enumerate(ctx.schema.settings)}
    out.sort(key=lambda c: order[c.key])
    return out


def needs(changes: list[Change]) -> set[str]:
    tokens: set[str] = set()
    for c in changes:
        tokens.update(c.setting.apply)
        if c.setting.apply_raise and c.raised():
            tokens.update(c.setting.apply_raise)
    return tokens


def build_plan(ctx: Context, changes: Optional[list[Change]] = None,
               env_lines: Optional[list[str]] = None) -> Plan:
    changes = pending_changes(ctx) if changes is None else changes
    tokens = needs(changes)
    env_changes = [c for c in changes if not c.setting.is_host]
    steps: list[Step] = []
    if env_changes or env_lines is not None:
        steps.append(Step("backup", "Back up wsi.env", f"to {ctx.host.paths.env_backups}/"))
    for c in changes:
        if c.setting.source == "tile_cache":
            steps.append(Step("tile_cache", "Set tile cache size",
                              f"{c.new}; check nginx config, then reload"))
        if c.setting.source == "access_log":
            steps.append(Step("access_log", "Set web access log",
                              f"{c.new}; check nginx config, then reload"))
    if env_changes or env_lines is not None:
        n = len(env_changes)
        steps.append(Step("write", "Write changes",
                          f"{n} setting{'s' if n != 1 else ''} to {ctx.host.paths.env}"))
    restarts_sync = False
    if "install" in tokens:
        steps.append(Step("install", "Run install.sh",
                          "rebuild pages, nginx config, restart (minutes)"))
        restarts_sync = True
    else:
        if "app" in tokens:
            steps.append(Step("restart_app", "Restart wsi-app", "a few seconds"))
        if "sync" in tokens:
            steps.append(Step("restart_sync", "Restart wsi-sync", "ends live sessions"))
            restarts_sync = True
    if any(s.id in ("restart_app", "restart_sync") for s in steps):
        targets = [n for n, sid in (("app", "restart_app"), ("sync", "restart_sync"))
                   if any(s.id == sid for s in steps)]
        steps.append(Step("health", "Health check", ", ".join(targets)))
    return Plan(changes, steps, restarts_sync, env_lines)


# --- wsi.env backups ---------------------------------------------------------------

def backup_env(ctx: Context) -> Path:
    d = ctx.host.paths.env_backups
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(d, 0o700)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = d / f"wsi.env.{stamp}"
    n = 1
    while dest.exists():
        n += 1
        dest = d / f"wsi.env.{stamp}.{n}"
    data = Path(os.path.realpath(ctx.host.paths.env)).read_bytes()
    fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    prune_backups(d)
    return dest


def list_backups(d: Path) -> list[Path]:
    try:
        files = [p for p in d.iterdir() if p.name.startswith("wsi.env.") and p.is_file()]
    except OSError:
        return []
    return sorted(files, key=lambda p: (p.stat().st_mtime, p.name))


def prune_backups(d: Path) -> None:
    for old in list_backups(d)[:-KEEP_BACKUPS]:
        try:
            old.unlink()
        except OSError:
            pass


def undo_plan(ctx: Context) -> tuple[Optional[Plan], Optional[Path]]:
    """The plan that puts the newest backup back, or (None, None)."""
    backups = list_backups(ctx.host.paths.env_backups)
    if not backups:
        return None, None
    src = backups[-1]
    text = src.read_text(encoding="utf-8")
    old = {k: v for k, v in EnvFile.parse(str(src), text).values().items() if v != ""}
    changes = []
    for key, st in ctx.schema.settings.items():
        if st.is_host:
            continue
        if ctx.current.get(key) != old.get(key):
            changes.append(Change(st, ctx.current.get(key), old.get(key)))
    return build_plan(ctx, changes, env_lines=text.splitlines(keepends=True)), src


# --- running the plan ------------------------------------------------------------------

Reporter = Callable[[str, bool, str], None]


def execute(ctx: Context, plan: Plan, report: Reporter,
            before_install: Callable[[], None] = lambda: None) -> Outcome:
    """Run ``plan``; ``report(title, ok, detail)`` is called after each step."""
    host = ctx.host
    out = Outcome(ok=True)
    backup: Optional[Path] = None
    wrote = False
    restarted: list[str] = []
    host_done: list[str] = []
    ids = {s.id for s in plan.steps}
    try:
        for step in plan.steps:
            if step.id == "backup":
                backup = backup_env(ctx)
                out.backup = backup
                report(step.title, True, str(backup))
            elif step.id == "tile_cache":
                change = next(c for c in plan.changes if c.setting.source == "tile_cache")
                ok, msg = nginx.set_tile_cache_size(host, change.new or "")
                report(step.title, ok, change.new if ok else _last_line(msg))
                if ok:
                    host_done.append("tile cache size")
                if not ok:
                    out.ok = False
                    out.lines.append("The tile cache size was not changed; nothing else was applied.")
                    out.lines += _tail(msg)
                    _refresh_host(ctx)
                    return out
            elif step.id == "access_log":
                change = next(c for c in plan.changes if c.setting.source == "access_log")
                ok, msg = nginx.set_access_log(host, change.new or "default")
                report(step.title, ok, change.new if ok else _last_line(msg))
                if ok:
                    host_done.append("web access log")
                if not ok:
                    out.ok = False
                    out.lines.append("The access log was not changed; wsi.env was not touched.")
                    out.lines += _tail(msg)
                    _refresh_host(ctx)
                    return out
            elif step.id == "write":
                write_env(ctx, plan)
                wrote = True
                report(step.title, True, step.detail)
            elif step.id == "install":
                before_install()
                rc = run_install(host)
                restarted = ["install"]
                if rc != 0:
                    report(step.title, False, f"install.sh exited with {rc}")
                    raise _Failed(f"install.sh exited with {rc}")
                report(step.title, True, "done")
            elif step.id == "restart_app":
                ok = host.restart("wsi-app.service")
                restarted.append("app")
                report(step.title, ok, "" if ok else "systemctl restart failed")
                if not ok:
                    raise _Failed("wsi-app could not be restarted")
            elif step.id == "restart_sync":
                ok = host.restart("wsi-sync.service")
                restarted.append("sync")
                report(step.title, ok, "" if ok else "systemctl restart failed")
                if not ok:
                    raise _Failed("wsi-sync could not be restarted")
            elif step.id == "health":
                ok, why = health(host, "restart_app" in ids, "restart_sync" in ids)
                report(step.title, ok, why)
                if not ok:
                    raise _Failed(why)
    except _Failed as exc:
        out.ok = False
        if wrote and backup is not None:
            out.rolled_back = rollback(ctx, backup, restarted, report)
            if out.rolled_back:
                out.lines.append("Not applied. The server is running with the previous settings.")
            else:
                out.lines.append("Not applied, and the previous settings did not come back cleanly.")
        else:
            out.lines.append(f"Not applied: {exc}")
        if host_done:
            out.lines.append(f"Kept (nginx accepted it): {', '.join(host_done)}.")
        out.lines.append("Details:  sudo journalctl -u wsi-app -u wsi-sync -n 50 --no-pager")
        _refresh_host(ctx)
        return out
    ctx.reload()
    return out


class _Failed(Exception):
    pass


def _refresh_host(ctx: Context) -> None:
    """After a failure: the nginx settings that did go through are in force
    now, so they are no longer pending; the wsi.env changes stay pending."""
    ctx.current.update(read_host_settings(ctx.host))
    for key in [k for k in ctx.pending if ctx.schema.settings[k].is_host]:
        ctx.set(key, ctx.pending[key])


def write_env(ctx: Context, plan: Plan) -> None:
    path = str(ctx.host.paths.env)
    if plan.env_lines is not None:
        lines = plan.env_lines
    else:
        with open(path, encoding="utf-8") as f:
            lines = f.readlines()
        edits = [(c.key, c.new) for c in plan.changes if not c.setting.is_host]
        lines = envfile_set.apply_changes(lines, edits, TOOL, HEADING)
    envfile_set.write_atomic(path, lines)


def run_install(host) -> int:
    env = dict(os.environ)
    # stay on the checkout that is deployed: this is a settings change, not
    # an update (update.sh sets the same flag after its own checkout)
    env["WSI_SKIP_TAG_CHECKOUT"] = "1"
    return host.stream(host.script("install.sh"), env=env)


def health(host, app: bool, sync: bool) -> tuple[bool, str]:
    parts = []
    if app:
        ok, why = host.wait_healthy("wsi-app.service", APP_HEALTH, APP_TIMEOUT)
        if not ok:
            return False, why
        parts.append("app ok")
    if sync:
        ok, why = host.wait_healthy("wsi-sync.service", SYNC_HEALTH, SYNC_TIMEOUT)
        if not ok:
            return False, why
        parts.append("sync ok")
    return True, ", ".join(parts)


def rollback(ctx: Context, backup: Path, restarted: list[str], report: Reporter) -> bool:
    host = ctx.host
    lines = backup.read_text(encoding="utf-8").splitlines(keepends=True)
    envfile_set.write_atomic(str(host.paths.env), lines)
    if "install" in restarted:
        ok = run_install(host) == 0
        report("Roll back", ok, "previous wsi.env restored, install.sh re-run")
        return ok
    app = "app" in restarted
    sync = "sync" in restarted
    ok = True
    if app:
        ok = host.restart("wsi-app.service") and ok
    if sync:
        ok = host.restart("wsi-sync.service") and ok
    if ok and (app or sync):
        ok, _ = health(host, app, sync)
    report("Roll back", ok, "previous wsi.env restored, services restarted")
    return ok


def _last_line(text: str) -> str:
    lines = [ln for ln in ui.plain(text).splitlines() if ln.strip()]
    return ui.fit(lines[-1].strip(), 50) if lines else "failed"


def _tail(text: str, n: int = 6) -> list[str]:
    lines = [ln for ln in ui.plain(text).splitlines() if ln.strip()]
    return [ui.fit("   " + ln.strip(), ui.WIDTH) for ln in lines[-n:]]
