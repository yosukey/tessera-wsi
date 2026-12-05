"""The state of the server: what the main menu header and "Status & checks"
show, and what ``tesseractl status --check`` exits with.

Collected once into a ``Snapshot`` so the header and the full screen agree,
and so the tests can build one from a fake host.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Optional

from . import rules, ui
from .host import version_tuple
from .rules import Context, Problem

SERVICES = ("wsi-app", "wsi-sync", "nginx")
STATE_TEXT = {"active": "running", "inactive": "stopped", "failed": "FAILED",
              "activating": "starting", "deactivating": "stopping",
              "reloading": "reloading", "unknown": "unknown"}
LOW_DISK = 10 * 1024**3
OLD_BACKUP_DAYS = 7


@dataclass
class Snapshot:
    services: dict[str, str] = field(default_factory=dict)       # name -> state
    since: dict[str, str] = field(default_factory=dict)
    installed: Optional[str] = None
    latest: Optional[str] = None
    latest_checked: bool = False
    clone_clean: Optional[bool] = None
    disk: Optional[tuple[int, int]] = None
    tile_used: Optional[int] = None
    tile_size: Optional[str] = None
    problems: list[Problem] = field(default_factory=list)
    file_notes: list[str] = field(default_factory=list)
    changed: int = 0
    backup_age: Optional[float] = None
    connections: Optional[int] = None
    workers: Optional[int] = None
    env_path: str = ""
    data_dir: str = ""

    @property
    def services_ok(self) -> bool:
        return all(s == "active" for s in self.services.values())

    @property
    def update_available(self) -> bool:
        a, b = version_tuple(self.installed), version_tuple(self.latest)
        return a is not None and b is not None and b > a

    def exit_code(self) -> int:
        """--check: 0 all well, 1 settings need attention, 2 a service is down."""
        if not self.services_ok:
            return 2
        return 1 if (self.problems or self.file_notes) else 0


def collect(ctx: Context, check_latest: bool = True) -> Snapshot:
    host = ctx.host
    snap = Snapshot(env_path=str(host.paths.env), data_dir=ctx.data_dir)
    for name in SERVICES:
        svc = host.service(name + ".service")
        snap.services[name] = svc.state
        snap.since[name] = svc.since
    snap.installed = host.deployed_version()
    if check_latest:
        snap.latest = host.latest_release()
        snap.latest_checked = True
        snap.clone_clean = host.clone_clean()
    snap.disk = host.disk(snap.data_dir)
    snap.tile_used = host.tile_cache_used()
    snap.tile_size = ctx.current.get("host:tile_cache_max_size")
    snap.problems = [p for p in rules.problems(ctx)]
    problem_keys = {p.key for p in snap.problems}
    for issue in ctx.env.issues(ctx.schema):
        if issue.key in problem_keys:
            continue
        where = f"line {issue.lineno}: " if issue.lineno else ""
        who = f"{issue.key} " if issue.key and issue.key not in issue.message else ""
        snap.file_notes.append(f"{where}{who}{issue.message}")
    snap.changed = sum(1 for k in ctx.schema.settings
                       if ctx.changed_from_default(k))
    snap.backup_age = host.latest_backup_age(ctx.eff("BACKUP_DIR")
                                             or f"{snap.data_dir}/backups")
    snap.connections = host.sync_connections()
    snap.workers = rules.sizing(ctx)[0] if snap.services.get("wsi-app") else None
    return snap


def state_text(term: ui.Term, state: str) -> str:
    text = STATE_TEXT.get(state, state)
    if state == "active":
        return term.green(text)
    if state in ("failed", "inactive", "unknown"):
        return term.red(text)
    return term.yellow(text)


def age_text(seconds: Optional[float]) -> str:
    if seconds is None:
        return "none found"
    days = int(seconds // 86400)
    if days >= 2:
        return f"{days} days ago"
    if days == 1:
        return "yesterday"
    hours = int(seconds // 3600)
    return f"{hours} h ago" if hours else "within the hour"


def version_line(term: ui.Term, snap: Snapshot) -> str:
    inst = snap.installed or "unknown"
    if snap.update_available:
        return f"{inst}   {term.cyan(snap.latest + ' available')}"
    if snap.latest_checked and snap.latest is None:
        return f"{inst}   (could not reach the release server)"
    if snap.latest_checked and version_tuple(snap.installed):
        return f"{inst}   up to date"
    return inst


def connections_text(n: Optional[int]) -> str:
    if n is None:
        return "unknown"
    if n == 0:
        return "no open live-sync connections"
    return f"{n} open live-sync connection" + ("s" if n != 1 else "")


def menu_header(term: ui.Term, snap: Snapshot, hostname: str) -> list[str]:
    """The block at the top of the main menu."""
    title = f"tesseractl  Tessera {snap.installed or ''} on {hostname}".rstrip()
    lines = [term.bold(ui.fit(title, ui.WIDTH)), ui.RULE]
    svc = "    ".join(f"{n} {state_text(term, s)}" for n, s in snap.services.items())
    lines.append(f" Services   {svc}")
    lines.append(f" Version    {version_line(term, snap)}")
    if snap.disk:
        free, total = snap.disk
        lines.append(ui.fit(f" Disk       {snap.data_dir}   {ui.fmt_bytes(free)} free of "
                            f"{ui.fmt_bytes(total)}", ui.WIDTH))
    lines.append(f" Live       {connections_text(snap.connections)}")
    n = len(snap.problems) + len(snap.file_notes)
    if n:
        lines.append(f" Attention  {term.flag('!')} {n} item{'s' if n != 1 else ''} "
                     "need attention (see Status & checks)")
    lines.append(ui.RULE)
    return lines


def screen(term: ui.Term, ctx: Context, snap: Snapshot) -> list[str]:
    lines = ui.header(term, ["Status & checks"], time.strftime("%Y-%m-%d %H:%M"))
    lines.append(" Services")
    for name, state in snap.services.items():
        since = f"since {snap.since[name]}" if snap.since.get(name) else ""
        extra = ""
        if name == "wsi-app" and state == "active" and snap.workers:
            extra = f"{snap.workers} workers"
        if name == "wsi-sync" and state == "active":
            extra = connections_text(snap.connections)
        word = STATE_TEXT.get(state, state)
        row = ui.fit(f"   {name:<11} {word:<9} {since:<13} {extra}".rstrip(), ui.WIDTH)
        lines.append(row.replace(word, state_text(term, state), 1))
    lines.append(" Version")
    lines.append(f"   installed   {snap.installed or 'unknown'}"
                 + ("" if snap.clone_clean is None else
                    "   clean checkout" if snap.clone_clean else
                    "   " + term.yellow("local changes in the clone")))
    if snap.latest_checked:
        if snap.latest is None:
            lines.append("   available   could not reach the release server")
        elif snap.update_available:
            lines.append(f"   available   {term.cyan(snap.latest)}   "
                         "(settings are kept when you update)")
        elif version_tuple(snap.installed) is None:
            lines.append(f"   available   {snap.latest}")
        else:
            lines.append(f"   available   {snap.latest}   up to date")
    lines.append(" Storage")
    if snap.disk:
        free, total = snap.disk
        low = "   " + term.red("low") if free < LOW_DISK else ""
        lines.append(f"   data        {ui.fmt_bytes(free)} free of {ui.fmt_bytes(total)}{low}")
    else:
        lines.append(ui.fit(f"   data        {snap.data_dir} not found", ui.WIDTH))
    if snap.tile_used is not None or snap.tile_size:
        used = ui.fmt_bytes(snap.tile_used) if snap.tile_used is not None else "unknown"
        size = f"of {snap.tile_size}" if snap.tile_size else "(size as installed)"
        lines.append(f"   tile cache  {used} used {size}")
    lines.append(ui.fit(f" Settings    {snap.env_path}", ui.WIDTH))
    groups = ctx.schema.groups
    for p in snap.problems:
        label = groups[p.group].label if p.group in groups else ""
        lines += _flagged(term, "!", label, p.message)
    for note in snap.file_notes:
        lines += _flagged(term, "!", "wsi.env", note)
    if not snap.problems and not snap.file_notes:
        lines.append(f"   {term.green('ok')}  no problems found")
    lines.append(f"   {term.flag('*')}  {snap.changed} setting{'s' if snap.changed != 1 else ''} "
                 "changed from default")
    lines.append(" Backup")
    age = age_text(snap.backup_age)
    old = snap.backup_age is None or snap.backup_age > OLD_BACKUP_DAYS * 86400
    lines.append(f"   last        {term.yellow(age) if old else age}"
                 "   (admin dashboard > Backup)")
    lines.append(ui.RULE)
    return lines


def _flagged(term: ui.Term, flag: str, label: str, message: str) -> list[str]:
    head = f"   {flag}  {ui.pad(label, 26)} " if label else f"   {flag}  "
    room = ui.WIDTH - len(head)
    words = ui.wrap(message, width=room - 1, indent="")
    out = []
    for i, w in enumerate(words):
        prefix = head if i == 0 else " " * len(head)
        out.append(prefix + w)
    if out:
        out[0] = out[0].replace(f"   {flag}  ", f"   {term.flag(flag)}  ", 1)
    return out


def plain_report(ctx: Context, snap: Snapshot) -> list[str]:
    """The same screen without colour, for pasting into a support request."""
    return [ui.plain(line) for line in screen(ui.Term(color=False), ctx, snap)]
