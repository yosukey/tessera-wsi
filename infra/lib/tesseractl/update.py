"""Update: the checks before it, then infra/update.sh as it is.

update.sh does the work (tag checkout and verification, DB snapshot,
install.sh, health checks, automatic roll-back); this screen only says what
is about to happen, checks the obvious things first, and runs it with the
terminal attached so its own output stays visible.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Optional

from . import ui
from .rules import Context
from .status import LOW_DISK, Snapshot, age_text

NOTES_LINES = 10


@dataclass
class Check:
    level: str          # ok | warn | fail
    text: str


def release_info(ctx: Context, tag: str) -> tuple[Optional[str], list[str], Optional[str]]:
    """(date, first lines of the tag message, release page URL). Fetches the
    tags into the clone as the operator; update.sh fetches them anyway."""
    host = ctx.host
    host.git("fetch", "--tags", "--quiet", "origin", timeout=60)
    r = host.git("for-each-ref", f"refs/tags/{tag}",
                 "--format=%(creatordate:short)%00%(contents)")
    date, notes = None, []
    if r.returncode == 0 and "\0" in r.stdout:
        date, body = r.stdout.split("\0", 1)
        body = re.sub(r"-----BEGIN [A-Z ]*SIGNATURE-----.*", "", body, flags=re.S)
        notes = [ln.rstrip() for ln in body.strip().splitlines()]
    url = None
    o = host.git("remote", "get-url", "origin")
    m = re.search(r"github\.com[:/]+([^/\s]+)/([^/\s]+?)(?:\.git)?/?$", o.stdout.strip())
    if o.returncode == 0 and m:
        url = f"https://github.com/{m.group(1)}/{m.group(2)}/releases/tag/{tag}"
    return (date.strip() or None) if date else None, notes, url


def prechecks(snap: Snapshot) -> list[Check]:
    out: list[Check] = []
    if snap.services_ok:
        out.append(Check("ok", "Services are running"))
    else:
        down = ", ".join(n for n, s in snap.services.items() if s != "active")
        out.append(Check("warn", f"Not running now: {down}. The update restarts them."))
    if snap.disk:
        free = snap.disk[0]
        if free < 2 * 1024**3:
            out.append(Check("fail", f"Only {ui.fmt_bytes(free)} free: free up space first"))
        elif free < LOW_DISK:
            out.append(Check("warn", f"Only {ui.fmt_bytes(free)} free"))
        else:
            out.append(Check("ok", f"{ui.fmt_bytes(free)} free"))
    if snap.clone_clean is False:
        out.append(Check("fail", "The clone has local changes; update.sh would stop. "
                                 "Ask your administrator."))
    age = snap.backup_age
    if age is None:
        out.append(Check("warn", "No backup found: make one in the admin dashboard"))
    elif age > 86400:
        out.append(Check("warn", f"Last backup was {age_text(age)}: "
                                 "make one in the admin dashboard"))
    else:
        out.append(Check("ok", f"Last backup {age_text(age)}"))
    if snap.connections:
        out.append(Check("warn", f"{snap.connections} open live-sync connections will be "
                                 "closed"))
    return out


def check_line(term: ui.Term, c: Check) -> str:
    tag = {"ok": term.green("[ ok ]"), "warn": term.yellow("[warn]"),
           "fail": term.red("[FAIL]")}[c.level]
    return ui.fit(f"   {tag}  {c.text}", ui.WIDTH + len(tag) - 6)


def screen(term: ui.Term, snap: Snapshot, info, checks: list[Check]) -> list[str]:
    date, notes, url = info
    lines = ui.header(term, ["Update"])
    lines.append(f" Installed   {snap.installed or 'unknown'}")
    lines.append(f" Latest      {term.cyan(snap.latest or '')}   {date or ''}".rstrip())
    lines.append("")
    if notes:
        lines.append(" Release notes")
        for ln in notes[:NOTES_LINES]:
            lines.append(ui.fit("   " + ln, ui.WIDTH))
        if len(notes) > NOTES_LINES:
            lines.append("   ...")
    if url:
        lines.append(ui.fit(f"   Full notes: {url}", ui.WIDTH))
    lines.append("")
    lines.append(" Before you update")
    lines += [check_line(term, c) for c in checks]
    lines.append("")
    lines += ui.wrap("The site is down for a few minutes. If the update fails, it rolls "
                     f"back to {snap.installed or 'the installed release'} automatically. "
                     "Your settings in /etc/wsi/wsi.env are kept.")
    lines.append(ui.RULE)
    return lines


def run_update(ctx: Context) -> int:
    env = {k: v for k, v in os.environ.items() if not k.startswith("TESSERACTL_")}
    return ctx.host.stream(ctx.host.script("update.sh"), env=env)


def reexec_status(ctx: Context) -> None:
    """Show the status with the updated tesseractl (the clone is on the new
    release now; this process still runs the old code)."""
    entry = str(ctx.host.paths.infra / "tesseractl.sh")
    os.execv("/bin/bash", ["/bin/bash", entry, "status"])
