"""tesseractl -- set up and control a Tessera server from the terminal.

Run through infra/tesseractl.sh (or the /usr/local/bin/tesseractl shim that
install.sh puts in place), which checks the tree it runs from and then runs
this file with ``python3 -I -B``:

    sudo tesseractl                      menu
    sudo tesseractl status [--check]     service, version and settings check
    sudo tesseractl config list|get|set|reset|undo|open ...
    sudo tesseractl update               the update screen
    sudo tesseractl maintenance          tile cache, restarts, logs
    sudo tesseractl tools                optional host tools

Settings are edited as *pending* changes first and applied together from
"Review & apply", which lists every step (backup, nginx, write, restarts)
before anything happens and rolls back when a step fails.
"""
from __future__ import annotations

import sys
from pathlib import Path

# -I leaves the script's own folder off sys.path; the package lives one up.
_LIB = Path(__file__).resolve().parent.parent
if str(_LIB) not in sys.path:
    sys.path.insert(0, str(_LIB))

import argparse  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import secrets  # noqa: E402
import signal  # noqa: E402
import socket  # noqa: E402
import urllib.request  # noqa: E402
from typing import Callable, Optional  # noqa: E402

from tesseractl import apply, maintenance, rules, status, ui, update  # noqa: E402
from tesseractl.host import Host, Paths  # noqa: E402
from tesseractl.rules import Context  # noqa: E402
from tesseractl.schema import (TIER_RANK, TIERS, Group, InputError, Schema,  # noqa: E402
                               Setting, display, is_true, parse_input)

REPO = _LIB.parent.parent

APPLY_TEXT = {
    "app": "restart wsi-app (a few seconds)",
    "sync": "restart wsi-sync (ends live sessions)",
    "install": "re-run install.sh (rebuilds the web pages; a few minutes)",
    "nginx_cache": "rewrite the nginx tile cache setting, then reload nginx",
    "nginx_reload": "reload nginx",
}
INPUT_HINT = {
    "bytes": "Enter a size such as 32G, 500M or 17179869184.",
    "nginx_size": "Enter a size such as 200g or 500m (k, m or g).",
    "seconds": "Enter a duration such as 90m, 2h or 45s.",
    "ms": "Enter a duration such as 500ms or 12s.",
    "int": "Enter a whole number.",
    "percent": "Enter a percentage such as 50.",
    "float": "Enter a number.",
    "list": "Enter the items separated by commas.",
    "cidr_list": "Enter addresses or ranges such as 10.0.0.0/8, separated by commas.",
    "host": "Enter a hostname, without https:// or a path.",
    "url_origin": "Enter a URL such as https://wsi.example.org.",
    "tz": "Enter a time zone name such as Asia/Tokyo.",
    "path": "Enter an absolute path.",
    "string": "Enter the value.",
}
VIEW_LABEL = {"basic": "Basic", "advanced": "Advanced", "expert": "Expert",
              "protected": "All"}


def _back(ans: Optional[str]) -> bool:
    """End of input, an empty answer, b or q: back to the previous screen."""
    return ans is None or ans.strip().lower() in ("", "b", "q")


def _rank(tier: str) -> int:
    return TIER_RANK[tier]


def apply_text(st: Setting) -> str:
    tokens = list(st.apply)
    if not tokens and not st.apply_raise:
        return "read only here"
    if "app" in tokens and "sync" in tokens:
        parts = ["restart wsi-app and wsi-sync (ends live sessions)"]
        tokens = [t for t in tokens if t not in ("app", "sync")]
    else:
        parts = []
    parts += [APPLY_TEXT[t] for t in tokens]
    if "install" in st.apply_raise:
        parts.append("raising it also re-runs install.sh (nginx upload limit)")
    return "; ".join(parts)


def group_apply(group: Group) -> str:
    tokens: list[str] = []
    for st in group.settings:
        for t in (*st.apply, *st.apply_raise):
            if t not in tokens:
                tokens.append(t)
    names = {"app": "app", "sync": "sync", "install": "install.sh",
             "nginx_cache": "nginx", "nginx_reload": "nginx"}
    out: list[str] = []
    for t in tokens:
        if names[t] not in out:
            out.append(names[t])
    return ", ".join(out) if out else "read only"


class App:
    """The interactive screens. ``ctx`` holds the settings and the pending
    changes; ``term`` writes the screens and reads the answers."""

    def __init__(self, ctx: Context, term: ui.Term, hostname: Optional[str] = None) -> None:
        self.ctx = ctx
        self.term = term
        self.view = "basic"
        self.hostname = hostname or socket.gethostname()
        self._latest: Optional[tuple] = None
        self.offline = False             # status --offline: never ask origin

    # --- small helpers ------------------------------------------------------
    def show(self, lines) -> None:
        self.term.show(lines)

    def say(self, text: str = "") -> None:
        for ln in (ui.wrap(text) if text else [""]):
            self.term.line(ln)

    def pause(self) -> None:
        self.term.ask(" Press Enter to continue > ")

    def pending_note(self) -> str:
        n = len(self.ctx.pending_keys())
        return f"{n} unsaved change{'s' if n != 1 else ''}" if n else ""

    def snapshot(self, check_latest: bool = False) -> status.Snapshot:
        fresh = check_latest or (self._latest is None and not self.offline)
        snap = status.collect(self.ctx, check_latest=fresh)
        if fresh:
            self._latest = (snap.latest, snap.clone_clean)
        elif self._latest is not None:
            snap.latest, snap.clone_clean = self._latest
            snap.latest_checked = True
        return snap

    def value_text(self, st: Setting, raw: Optional[str]) -> str:
        if st.editor == "workers":
            return self.workers_text()
        if st.source == "tile_cache" and raw is None:
            return "as installed"
        return display(st, raw)

    def workers_text(self) -> str:
        """Worker processes after the pending changes: "Auto (4)", "6", "50 % of cores (4)"."""
        ctx = self.ctx
        mode = rules.workers_mode(ctx)
        w = rules.sizing(ctx)[0]
        n = f" ({w})" if w is not None else ""
        if mode == "fixed":
            return ctx.raw("UVICORN_WORKERS") or ""
        if mode == "percent":
            return f"{ctx.raw('UVICORN_WORKERS_PERCENT')} % of cores{n}"
        return f"Auto{n}"

    def row_value(self, st: Setting) -> str:
        ctx = self.ctx
        if st.editor == "workers":
            text = self.workers_text()
            if any(ctx.is_pending_change(k) for k in ("UVICORN_WORKERS", "UVICORN_WORKERS_PERCENT")):
                return "-> " + text
            return text
        if ctx.is_pending_change(st.key):
            return (f"{self.value_text(st, ctx.current.get(st.key))} -> "
                    f"{self.value_text(st, ctx.pending[st.key])}")
        text = self.value_text(st, ctx.current.get(st.key))
        if ctx.changed_from_default(st.key) and st.default is not None and not st.is_host:
            text += f"   default {display(st, None)}"
        return text

    def flags(self, keys: list[str], problem: bool) -> str:
        ctx = self.ctx
        f = "!" if problem else ""
        if any(ctx.changed_from_default(k) for k in keys):
            f += "*"
        if any(ctx.is_pending_change(k) for k in keys):
            f += "->"
        return f

    def flag_lines(self, flag: str, message: str, indent: int = 3) -> list[str]:
        """"   !  message", wrapped under the message, the flag in colour."""
        head = " " * indent + flag + "  "
        body = ui.wrap(message, width=ui.WIDTH - len(head) - 1, indent="")
        out = [head + body[0]] + [" " * len(head) + b for b in body[1:]]
        out[0] = " " * indent + self.term.flag(flag) + out[0][indent + 1:]
        return out

    def styled_flags(self, flags: str, width: int) -> str:
        padded = flags.ljust(width)
        return "".join(self.term.flag(c) if c in "!*" else c for c in padded)

    # --- main menu -------------------------------------------------------------
    def main_menu(self) -> int:
        while True:
            snap = self.snapshot()
            lines = status.menu_header(self.term, snap, self.hostname)
            update_desc = (f"Install {snap.latest}" if snap.update_available
                           else "Check for a new release")
            settings_desc = "Change server settings"
            if self.pending_note():
                settings_desc += f" ({self.pending_note()})"
            items = [("1", "Status & checks", "Service health, version, setting problems"),
                     ("2", "Settings", settings_desc),
                     ("3", "Update", update_desc),
                     ("4", "Maintenance", "Tile cache, restarts, logs, undo"),
                     ("5", "Optional tools", "Security updates, fail2ban, disk health")]
            lines.append("")
            for key, name, desc in items:
                lines.append(ui.fit(f"   {key}  {name:<20} {desc}", ui.WIDTH))
            lines += ["", "   q  Quit", ""]
            self.show(lines)
            ans = self.term.ask(" Select [1-5, q] > ")
            if ans is None or ans.lower() == "q":
                if self.ctx.pending_keys() and ans is not None:
                    if not self.term.confirm(f" Quit and discard {self.pending_note()}?"):
                        continue
                return 0
            if ans == "1":
                self.status_screen()
            elif ans == "2":
                self.settings_list()
            elif ans == "3":
                self.update_screen()
            elif ans == "4":
                self.maintenance_menu()
            elif ans == "5":
                self.tools_screen()

    # --- status ------------------------------------------------------------------
    def status_screen(self) -> None:
        snap = self.snapshot()
        while True:
            self.show(status.screen(self.term, self.ctx, snap))
            keys = []
            if snap.problems:
                keys.append("[f] fix the first problem")
            keys += ["[r] check again", "[b] back"]
            self.show(ui.keys_line(*keys))
            ans = self.term.ask(" > ")
            if _back(ans):
                return
            if ans.lower() == "r":
                snap = self.snapshot(check_latest=True)
            elif ans.lower() == "f" and snap.problems:
                p = snap.problems[0]
                if p.group in self.ctx.schema.groups:
                    self.group_screen(self.ctx.schema.groups[p.group])
                snap = self.snapshot()

    # --- settings list ---------------------------------------------------------------
    def visible_group(self, g: Group, probs: dict) -> bool:
        if _rank(g.tier) <= _rank(self.view):
            return True
        keys = [s.key for s in g.settings]
        return bool(probs.get(g.id)) or any(self.ctx.is_pending_change(k) for k in keys)

    def settings_list(self) -> None:
        ctx = self.ctx
        while True:
            probs = rules.problems_by_group(ctx)
            right = f"view: {VIEW_LABEL[self.view]}"
            if self.pending_note():
                right += f"   {self.pending_note()}"
            lines = ui.header(self.term, ["Settings"], right)
            shown: list[Group] = []
            banner = []
            for gid in ("breakglass", "initial_admin"):
                for p in probs.get(gid, []):
                    banner.append(p.message)
            table = [ui.fit("  #  Group                      Flag  Summary"
                            + " " * 25 + "Tier", ui.WIDTH)]
            hidden: dict[str, int] = {}
            for cat in ctx.schema.categories:
                rows = []
                for g in cat.groups:
                    if not self.visible_group(g, probs):
                        hidden[g.tier] = hidden.get(g.tier, 0) + 1
                        continue
                    shown.append(g)
                    n = len(shown)
                    flags = self.flags([s.key for s in g.settings], bool(probs.get(g.id)))
                    summ = ui.pad(rules.summary(ctx, g), 31)
                    rows.append(f"{n:>3}  {ui.pad(g.label, 26)} "
                                f"{self.styled_flags(flags, 5)} {summ} "
                                f"{self.term.tier(g.tier, ui.TIER_LABEL[g.tier])}")
                if rows:
                    table.append(" " + self.term.bold(cat.label))
                    table += rows
            for msg in banner:
                idx = next((i for i, g in enumerate(shown, 1)
                            if g.id in ("breakglass", "initial_admin")
                            and any(p.message == msg for p in probs.get(g.id, []))), None)
                ref = f"[{idx}]" if idx else ""
                lines.append(f" {self.term.red('!!')} " + ui.pad(msg, ui.WIDTH - 5 - len(ref))
                             + ref)
            if banner:
                lines.append(ui.RULE)
            lines += table
            lines.append(ui.RULE)
            if hidden:
                total = sum(hidden.values())
                parts = ", ".join(f"{ui.TIER_LABEL[t]} {hidden[t]}" for t in TIERS if t in hidden)
                lines.append(f" {total} group{'s' if total != 1 else ''} hidden: {parts}")
            lines.append(f" {self.term.flag('*')} changed from default   "
                         f"{self.term.flag('!')} needs attention   -> unsaved")
            keys = ["[#] open"]
            for k, v in (("f", "basic"), ("d", "advanced"), ("x", "expert"), ("a", "protected")):
                if v != self.view:
                    keys.append(f"[{k}] {VIEW_LABEL[v]} view")
            keys += ["[/] search"]
            if ctx.pending_keys():
                keys.append("[s] review & apply")
            keys.append("[b] back")
            lines += ui.keys_line(*keys)
            self.show(lines)
            ans = self.term.ask(" > ")
            if _back(ans):
                return
            low = ans.lower()
            views = {"f": "basic", "d": "advanced", "x": "expert", "a": "protected"}
            if low in views:
                self.view = views[low]
            elif low == "/":
                self.search()
            elif low.startswith("/") and len(low) > 1:
                self.search(ans[1:].strip())
            elif low == "s":
                self.review()
            elif ans.isdigit() and 1 <= int(ans) <= len(shown):
                self.group_screen(shown[int(ans) - 1])

    def search(self, term_text: Optional[str] = None) -> None:
        ctx = self.ctx
        if term_text is None:
            term_text = self.term.ask(" Search for (a word, or a key such as JWT_TTL) > ")
        if not term_text:
            return
        q = term_text.lower()
        hits = []
        for st in ctx.schema.settings.values():
            g = ctx.schema.groups[st.group]
            text = " ".join([st.key, st.label, st.help, g.label]).lower()
            if q in text:
                hits.append(st)
        lines = ui.header(self.term, ["Settings", f"search: {term_text}"],
                          f"{len(hits)} found")
        for i, st in enumerate(hits[:30], 1):
            g = ctx.schema.groups[st.group]
            lines.append(f"{i:>3}  {ui.pad(g.label, 24)} {ui.pad(st.label, 30)} "
                         + self.term.tier(st.tier, ui.TIER_LABEL[st.tier]))
        if not hits:
            lines.append(" Nothing matches.")
        if len(hits) > 30:
            lines.append(f" ... and {len(hits) - 30} more; search for something narrower.")
        lines.append(ui.RULE)
        self.show(lines)
        if not hits:
            self.pause()
            return
        ans = self.term.ask(" Open which [#, b] > ")
        if ans and ans.isdigit() and 1 <= int(ans) <= min(len(hits), 30):
            st = hits[int(ans) - 1]
            if st.hidden_in_list:
                st = ctx.schema.settings["UVICORN_WORKERS"]
            self.edit(st)

    # --- one group ------------------------------------------------------------------
    def group_rows(self, g: Group, view: str) -> tuple[list[Setting], dict[str, int]]:
        ctx = self.ctx
        pkeys = rules.problem_keys(ctx)
        rows: list[Setting] = []
        hidden: dict[str, int] = {}
        for st in g.settings:
            if st.hidden_in_list:
                continue
            if _rank(st.tier) <= _rank(view) or st.key in pkeys \
                    or ctx.is_pending_change(st.key):
                rows.append(st)
            else:
                hidden[st.tier] = hidden.get(st.tier, 0) + 1
        return rows, hidden

    def group_head(self, g: Group) -> list[str]:
        ctx = self.ctx
        lines = ui.header(self.term, ["Settings", g.label], f"applies by: {group_apply(g)}")
        lines += ui.wrap(g.help)
        lines.append("")
        if g.kind == "feature":
            state = rules.feature_state(ctx, g.id)
            word = {"on": "On", "off": "Off", "incomplete": "Incomplete"}[state]
            col = self.term.red if (state == "on" and g.id == "breakglass") \
                or state == "incomplete" else (lambda s: s)
            lines.append(f" State    {col(word)}")
        if g.id == "workers_memory":
            mem = ctx.host.mem_total()
            res = rules.sizing_text(*rules.sizing(ctx))
            hw = f"{ctx.host.cpu_cores()} cores" + (f", {ui.fmt_bytes(mem)} RAM" if mem else "")
            lines.append(ui.fit(f" Result   {res:<40} {hw}", ui.WIDTH))
        if g.id == "tile_cache":
            used = ctx.host.tile_cache_used()
            if used is not None:
                lines.append(f" Used     {ui.fmt_bytes(used)}")
        preset = rules.current_preset(ctx, g.id)
        if preset:
            lines.append(f" Preset   {preset}")
        for p in rules.problems_by_group(ctx).get(g.id, []):
            for i, ln in enumerate(ui.wrap(p.message, width=ui.WIDTH - 6, indent="")):
                lines.append((f" {self.term.flag('!')}  " if i == 0 else "    ") + ln)
        if lines[-1] == "":
            lines.pop()
        return lines

    def group_screen(self, g: Group) -> None:
        ctx = self.ctx
        view = self.view if _rank(self.view) >= _rank(g.tier) else g.tier
        while True:
            lines = self.group_head(g)
            lines.append(ui.RULE)
            lines.append("  #  Tier       Flag  Setting                         Value")
            rows, hidden = self.group_rows(g, view)
            pkeys = rules.problem_keys(ctx)
            for i, st in enumerate(rows, 1):
                keys = [st.key] if st.editor != "workers" else \
                    ["UVICORN_WORKERS", "UVICORN_WORKERS_PERCENT"]
                flags = self.flags(keys, any(k in pkeys for k in keys))
                head = (f"{i:>3}  {self.term.tier(st.tier, ui.pad(ui.TIER_LABEL[st.tier], 10))} "
                        f"{self.styled_flags(flags, 5)} {ui.pad(st.label, 31)} ")
                lines.append(head + ui.fit(self.row_value(st), ui.WIDTH - 54))
            if hidden:
                n = sum(hidden.values())
                parts = ", ".join(f"{hidden[t]} {ui.TIER_LABEL[t]}" for t in TIERS if t in hidden)
                lines.append(f"     + {parts} setting{'s' if n != 1 else ''} hidden   [x] show")
            see = [ctx.schema.groups[s] for s in g.see_also if s in ctx.schema.groups]
            if see:
                lines.append("")
                lines.append(ui.fit(" See also   " + "   ".join(
                    f"{s.label} [g{i}]" for i, s in enumerate(see, 1)), ui.WIDTH))
            if g.dashboard:
                lines.append(ui.fit(f" Dashboard  {g.dashboard}", ui.WIDTH))
            lines.append(ui.RULE)
            keys = ["[#] edit"]
            if g.kind == "feature":
                keys.append("[o] turn off" if rules.feature_state(ctx, g.id) != "off"
                            else "[e] enable")
            if g.id in rules.PRESETS:
                keys.append("[p] preset")
            if any(self.resettable(st) for st in g.settings):
                keys.append("[r] reset group")
            if ctx.pending_keys():
                keys.append("[s] review & apply")
            keys += ["[?] help", "[b] back"]
            lines += ui.keys_line(*keys)
            self.show(lines)
            ans = self.term.ask(" > ")
            if _back(ans):
                return
            low = ans.lower()
            if ans.isdigit() and 1 <= int(ans) <= len(rows):
                self.edit(rows[int(ans) - 1])
            elif low in ("x", "a", "d"):
                view = "protected"
            elif low == "e" and g.kind == "feature":
                self.enable_feature(g)
            elif low == "o" and g.kind == "feature":
                self.disable_feature(g)
            elif low == "p" and g.id in rules.PRESETS:
                self.preset(g)
            elif low == "r":
                self.reset_group(g)
            elif low == "s" and ctx.pending_keys():
                self.review()
            elif low == "?":
                self.group_help(g)
            elif re.fullmatch(r"g[0-9]+", low) and 1 <= int(low[1:]) <= len(see):
                self.group_screen(see[int(low[1:]) - 1])

    def group_help(self, g: Group) -> None:
        lines = ui.header(self.term, ["Settings", g.label, "Help"])
        lines += ui.wrap(g.help)
        if g.dashboard:
            lines += ui.wrap(f"In the admin dashboard: {g.dashboard}.")
        for st in g.settings:
            if st.hidden_in_list:
                continue
            lines.append("")
            name = st.key if not st.is_host else "(nginx)"
            row = ui.fit(f" {st.label}   {name}   {ui.TIER_LABEL[st.tier]}", ui.WIDTH)
            lines.append(row.replace(st.label, self.term.bold(st.label), 1))
            lines += ui.wrap(st.help, indent="   ")
            lines += ui.wrap(f"Default: {display(st, None)}. Applies: {apply_text(st)}.",
                             indent="   ")
        lines.append(ui.RULE)
        self.show(lines)
        self.pause()

    def resettable(self, st: Setting) -> bool:
        return (not st.read_only and st.type != "secret" and st.protect != "danger"
                and not st.is_host and self.ctx.raw(st.key) is not None)

    def reset_group(self, g: Group) -> None:
        targets = [st for st in g.settings if self.resettable(st)]
        if not targets:
            self.say("Nothing to reset: every setting here is at its default.")
            self.pause()
            return
        self.propose({st.key: None for st in targets},
                     "Reset these settings to their defaults?")

    def preset(self, g: Group) -> None:
        presets = rules.PRESETS[g.id]
        cur = rules.current_preset(self.ctx, g.id)
        lines = ["", " Presets"]
        for i, (name, changes) in enumerate(presets, 1):
            mark = "   (current)" if name == cur else ""
            desc = ", ".join(f"{self.ctx.schema.settings[k].label} "
                             f"{display(self.ctx.schema.settings[k], v)}"
                             for k, v in changes.items())
            lines.append(ui.fit(f"   {i}  {name:<18} {desc}{mark}", ui.WIDTH))
        self.show(lines)
        ans = self.term.ask(f" Select [1-{len(presets)}, b] > ")
        if ans and ans.isdigit() and 1 <= int(ans) <= len(presets):
            self.propose(dict(presets[int(ans) - 1][1]))

    # --- proposing changes ------------------------------------------------------------
    def propose(self, changes: dict[str, Optional[str]], question: str = "Keep this change?",
                extra: Optional[Callable[[], list[str]]] = None) -> bool:
        """Show what ``changes`` would do, keep them as pending when the operator
        says yes, put the previous pending state back otherwise."""
        ctx = self.ctx
        before = dict(ctx.pending)
        groups = {ctx.schema.settings[k].group for k in changes}
        was = rules.sizing_text(*rules.sizing(ctx)) if "workers_memory" in groups else None
        for k, v in changes.items():
            ctx.set(k, v)
        lines = [""]
        for k in changes:
            st = ctx.schema.settings[k]
            old = self.value_text(st, ctx.current.get(k)) if st.editor != "workers" \
                else display(st, ctx.current.get(k))
            new = self.value_text(st, ctx.raw(k)) if st.editor != "workers" \
                else display(st, ctx.raw(k))
            if old == new and not ctx.is_pending_change(k):
                continue
            lines.append(ui.fit(f"   {st.label}: {old} -> {new}", ui.WIDTH))
        if was is not None:
            now = rules.sizing_text(*rules.sizing(ctx))
            lines.append(f"   Result   {now}")
            lines.append(f"            was {was}")
        if extra:
            lines += extra()
        for p in rules.problems(ctx):
            if p.key in changes:
                lines += self.flag_lines("!", p.message)
        lines.append("")
        self.show(lines)
        if self.term.confirm(f" {question}", default=True):
            n = len(ctx.pending_keys())
            self.say(f"Saved for review. {n} unsaved change{'s' if n != 1 else ''}. "
                     "Press [s] in Settings to apply.")
            self.term.line("")
            return True
        ctx.pending.clear()
        ctx.pending.update(before)
        ctx._sizing_cache.clear()
        self.say("Not changed.")
        return False

    # --- editing one setting -----------------------------------------------------------
    def setting_head(self, st: Setting) -> list[str]:
        ctx = self.ctx
        g = ctx.schema.groups[st.group]
        lines = ui.header(self.term, ["Settings", g.label, st.label])
        if st.protect:
            word = {"secret": "PROTECTED", "danger": "DANGER", "fixed": "READ ONLY",
                    "internal": "READ ONLY"}[st.protect]
            lines.append(f" {self.term.yellow(word)}")
        lines += ui.wrap(st.help)
        lines.append("")
        cur = self.value_text(st, ctx.current.get(st.key))
        dflt = display(st, None)
        lines.append(ui.fit(f" Current   {cur}" + (f"   default {dflt}"
                                                     if cur != dflt and not st.is_host
                                                     and st.type != "secret" else ""),
                            ui.WIDTH))
        if ctx.is_pending_change(st.key):
            lines.append(ui.fit(f" Pending   {self.value_text(st, ctx.pending[st.key])}",
                                ui.WIDTH))
        if st.is_host:
            where = {"tile_cache": str(ctx.host.paths.tile_cache_size),
                     "access_log": str(ctx.host.paths.access_log)}[st.source or ""]
            lines.append(ui.fit(f" Stored    {where}", ui.WIDTH))
        else:
            lines.append(f" Key       {st.key}")
        lines += ui.labelled("Applies", apply_text(st))
        if st.requires and not is_true(ctx.eff(st.requires)):
            req = ctx.schema.settings[st.requires]
            lines += ui.wrap(f"Only used while '{req.label}' is on.")
        return lines

    def edit(self, st: Setting) -> None:
        if st.editor == "workers":
            return self.edit_workers()
        if st.read_only:
            return self.show_read_only(st)
        if st.type == "secret":
            return self.regenerate(st)
        self.edit_value(st)

    def read_answer(self, st: Setting) -> Optional[str] | type:
        """The raw value typed for ``st``: a string, None for "back to the
        default", or ``Cancel``."""
        ctx = self.ctx
        if st.type in ("bool", "enum"):
            choices = ["on", "off"] if st.type == "bool" else list(st.choices)
            lines = [""]
            for i, c in enumerate(choices, 1):
                lines.append(f"   {i}  {c}")
            if st.default is not None or st.default_label:
                lines.append(f"   d  default ({display(st, None)})")
            self.show(lines)
            while True:
                ans = self.term.ask(f" Select [1-{len(choices)}, d, b] > ")
                if _back(ans):
                    return Cancel
                if ans.lower() == "d":
                    return None
                if ans.isdigit() and 1 <= int(ans) <= len(choices):
                    ans = choices[int(ans) - 1]
                try:
                    return parse_input(st, ans, ctx.data_dir)
                except InputError as exc:
                    self.say(str(exc))
        hint = INPUT_HINT.get(st.type, "")
        no_default = st.source == "tile_cache"
        if st.type == "extensions":
            hint = ("Supported: " + ", ".join(st.choices) + ". Enter the full list, or "
                    "+.ext / -.ext to add or remove one.")
        tail = " Enter cancels." if no_default else \
            " Type 'default' for the default; Enter cancels."
        self.show([""] + ui.wrap(hint + tail))
        while True:
            ans = self.term.ask(" New value > ")
            if ans is None or ans == "":
                return Cancel
            if ans.lower() == "default" and not no_default:
                return None
            if st.type == "extensions" and all(t[:1] in "+-" for t in ans.split()):
                cur = [e for e in re.split(r"[\s,]+", ctx.eff(st.key) or "") if e]
                for tok in ans.split():
                    ext = tok[1:].lower()
                    ext = ext if ext.startswith(".") else f".{ext}"
                    if tok[0] == "+" and ext not in cur:
                        cur.append(ext)
                    if tok[0] == "-" and ext in cur:
                        cur.remove(ext)
                ans = ",".join(cur)
            try:
                return parse_input(st, ans, ctx.data_dir)
            except InputError as exc:
                self.say(str(exc))

    def edit_value(self, st: Setting) -> None:
        ctx = self.ctx
        lines = self.setting_head(st)
        if st.source == "access_log" and ctx.current.get(st.key) == "custom":
            lines += ui.wrap("The snippet was edited by hand (custom). Choosing a preset "
                             "replaces it.")
        self.show(lines)
        new = self.read_answer(st)
        if new is Cancel:
            return
        if st.protect == "danger" and self.widens(st, new):
            self.show([""] + [self.term.red(ln) for ln in ui.wrap(st.danger_on)])
            if not self.term.type_to_confirm(st.key):
                self.say("Not changed.")
                return
        self.propose({st.key: new}, extra=lambda: self.value_notes(st, new))

    def widens(self, st: Setting, new: Optional[str]) -> bool:
        if st.type == "bool":
            return is_true(new if new is not None else st.default)
        return True

    def value_notes(self, st: Setting, new: Optional[str]) -> list[str]:
        out = []
        if st.type == "bytes" and new is not None:
            out.append(f"   ({int(new):,} bytes)")
        if st.key == "WSI_MAX_UPLOAD_BYTES" and new is not None:
            disk = self.ctx.host.disk(self.ctx.data_dir)
            if disk:
                ok = disk[0] > int(new) * 2
                tag = self.term.green("OK") if ok else self.term.yellow("Note")
                out.append(f"   {tag}  Free space on {self.ctx.data_dir}: {ui.fmt_bytes(disk[0])}")
        if st.apply_raise and new is not None:
            ch = apply.Change(st, self.ctx.current.get(st.key), new)
            if ch.raised():
                out.append("   Raising it re-runs install.sh to raise the nginx upload limit.")
        return out

    def show_read_only(self, st: Setting) -> None:
        ctx = self.ctx
        lines = self.setting_head(st)
        lines.append("")
        if st.protect == "fixed":
            lines += ui.wrap("This value is built into the service units, nginx or "
                             "install.sh, so tesseractl does not change it.")
        else:
            lines += ui.wrap("This is not a setting for wsi.env; it is shown so a stray "
                             "line can be found and removed.")
        can_remove = ctx.current.get(st.key) is not None and (
            st.protect == "internal" or ctx.changed_from_default(st.key))
        if can_remove:
            lines.append("")
            lines += ui.wrap("[r] remove it from wsi.env (the built-in value is used)")
        lines.append(ui.RULE)
        self.show(lines)
        ans = self.term.ask(" [r] remove  [b] back > " if can_remove else " [b] back > ")
        if can_remove and ans and ans.lower() == "r":
            self.propose({st.key: None}, "Remove this line?")

    def regenerate(self, st: Setting) -> None:
        ctx = self.ctx
        lines = self.setting_head(st)
        missing = len(ctx.raw(st.key) or "") < st.min_length
        if missing:
            lines += ["", " The key is missing or too short. A new random key will be made."]
        else:
            lines += ["", " Regenerating it will:"]
            lines += [ui.fit(f"   - {e}", ui.WIDTH) for e in st.regenerate_effects]
            if st.regenerate_keeps:
                lines += ui.wrap(st.regenerate_keeps)
        conns = ctx.host.sync_connections()
        if "sync" in st.apply and conns:
            lines.append(f"           {conns} open live-sync connections will be closed")
        lines += ["", " There is no way to type a value here; a new random key is generated."]
        self.show(lines)
        if missing:
            ok = self.term.confirm(" Generate a new key?", default=True)
        else:
            ok = self.term.type_to_confirm(st.key)
        if not ok:
            self.say("Not changed.")
            return
        ctx.set(st.key, secrets.token_hex(st.secret_bytes))
        n = len(ctx.pending_keys())
        self.say(f"New key made. {n} unsaved change{'s' if n != 1 else ''}. "
                 "Press [s] in Settings to apply.")

    def edit_workers(self) -> None:
        ctx = self.ctx
        st = ctx.schema.settings["UVICORN_WORKERS"]
        lines = self.setting_head(st)
        lines = [ln.replace(" Key       UVICORN_WORKERS",
                            " Keys      UVICORN_WORKERS, UVICORN_WORKERS_PERCENT")
                 for ln in lines]
        lines[lines.index(next(ln for ln in lines if ln.startswith(" Current")))] = \
            f" Current   {self.workers_text()}"
        cores = ctx.host.cpu_cores()
        lines += ["",
                  "   1  Auto                    recommended",
                  "   2  Fixed number            for example 6",
                  "   3  Percent of CPU cores    for example 50 %", ""]
        self.show(lines)
        ans = self.term.ask(" Select [1-3, b] > ")
        if ans == "1":
            self.propose({"UVICORN_WORKERS": None, "UVICORN_WORKERS_PERCENT": None})
        elif ans == "2":
            while True:
                n = self.term.ask(f" Number of workers [1-{cores * 2}] > ")
                if not n:
                    return
                try:
                    raw = parse_input(st, n)
                except InputError as exc:
                    self.say(str(exc))
                    continue
                self.propose({"UVICORN_WORKERS": raw, "UVICORN_WORKERS_PERCENT": None})
                return
        elif ans == "3":
            pst = ctx.schema.settings["UVICORN_WORKERS_PERCENT"]
            while True:
                n = self.term.ask(" Percent of the CPU cores [1-100] > ")
                if not n:
                    return
                try:
                    raw = parse_input(pst, n)
                except InputError as exc:
                    self.say(str(exc))
                    continue
                self.propose({"UVICORN_WORKERS": None, "UVICORN_WORKERS_PERCENT": raw})
                return

    # --- optional features -----------------------------------------------------------
    def ask_value(self, st: Setting, prompt: str, check=None) -> Optional[str] | type:
        while True:
            ans = self.term.ask(prompt)
            if ans is None or ans == "":
                return Cancel
            try:
                raw = parse_input(st, ans, self.ctx.data_dir)
                if check:
                    check(raw)
                return raw
            except InputError as exc:
                self.say(str(exc))

    def enable_feature(self, g: Group) -> None:
        ctx = self.ctx
        s = ctx.schema.settings
        lines = ui.header(self.term, ["Settings", g.label, "Enable"])
        lines += ui.wrap(g.help)
        lines += [""] + ui.wrap("Press Enter on an empty answer to cancel; nothing is "
                                "saved until the last step.")
        self.show(lines)
        if g.id == "lan_direct":
            self.say("The hostname of the LAN-only HTTPS route, for example "
                     "lan.wsi.example.org. Its TLS certificate must cover it.")
            host = self.ask_value(s["WSI_LAN_HOST"], " LAN hostname > ")
            if host is Cancel:
                return
            self.propose({"WSI_LAN_HOST": host}, "Enable the LAN-direct route?")
        elif g.id == "cf_access":
            changes: dict[str, Optional[str]] = {}
            self.say("Step 1 of 3. Your Cloudflare team domain, for example "
                     "your-team.cloudflareaccess.com.")
            team = self.ask_value(s["CF_ACCESS_TEAM_DOMAIN"], " Team domain > ")
            if team is Cancel:
                return
            n = cloudflare_keys(team)
            if n is None:
                self.say(f"Could not fetch signing keys from {team}. Check the name; "
                         "this server must reach it to verify sign-ins.")
                if not self.term.confirm(" Continue anyway?"):
                    return
            else:
                self.term.line(f"   OK  signing keys found ({n})")
            changes["CF_ACCESS_TEAM_DOMAIN"] = team
            self.say("Step 2 of 3. Paste the Application Audience (AUD) Tag from the "
                     "Cloudflare Zero Trust dashboard: Access > Applications > (your "
                     "application) > Overview.")
            aud = self.ask_value(s["CF_ACCESS_AUD"], " AUD tag > ")
            if aud is Cancel:
                return
            if not re.fullmatch(r"[0-9a-f]{64}", aud):
                self.say("An AUD tag is usually 64 hexadecimal characters.")
                if not self.term.confirm(" Use it anyway?"):
                    return
            else:
                self.term.line("   OK  64 hex characters")
            changes["CF_ACCESS_AUD"] = aud
            shared = shared_domain(ctx)
            if shared:
                self.say(f"Step 3 of 3. The LAN-direct route is on. Share the sign-in "
                         f"between both addresses (cookie domain {shared})?")
                if self.term.confirm(" Share sign-in?"):
                    changes["WSI_SESSION_COOKIE_DOMAIN"] = shared
            self.propose(changes, "Enable Cloudflare Access?")
        elif g.id == "breakglass":
            st = s["WSI_BREAKGLASS_NOAUTH"]
            self.show([""] + [self.term.red(ln) for ln in ui.wrap(st.danger_on)])
            if not self.term.type_to_confirm(st.key):
                self.say("Not changed.")
                return
            self.propose({st.key: "1"}, "Turn break-glass access on?")

    def disable_feature(self, g: Group) -> None:
        self.propose(rules.feature_disable_changes(g.id), f"Turn off {g.label}?")

    # --- review & apply ---------------------------------------------------------------
    def review(self) -> None:
        ctx = self.ctx
        while True:
            plan = apply.build_plan(ctx)
            if plan.empty:
                self.say("No unsaved changes.")
                return
            self.show(self.review_lines(plan))
            ans = self.term.ask(" > ")
            if _back(ans) or ans.lower() == "e":
                return
            low = ans.lower()
            if low == "y":
                self.run_plan(plan, f"Applying {len(plan.changes)} "
                              f"change{'s' if len(plan.changes) != 1 else ''}")
                return
            if low == "d":
                if self.term.confirm(f" Discard {self.pending_note()}?"):
                    ctx.discard()
                    self.say("Discarded.")
                    return

    def review_lines(self, plan: apply.Plan, title: str = "Review & apply") -> list[str]:
        ctx = self.ctx
        n = len(plan.changes)
        lines = ui.header(self.term, [title], f"{n} change{'s' if n != 1 else ''}")
        lines.append(" Group              Setting                    Before         After")
        for c in plan.changes:
            g = ctx.schema.groups[c.setting.group]
            before = self.value_text(c.setting, c.old) if c.setting.editor != "workers" \
                else display(c.setting, c.old)
            after = self.value_text(c.setting, c.new) if c.setting.editor != "workers" \
                else display(c.setting, c.new)
            lines.append(f" {ui.pad(g.label, 18)} {ui.pad(c.setting.label, 26)} "
                         f"{ui.pad(before, 14)} {ui.fit(after, ui.WIDTH - 63)}")
        keys = {c.key for c in plan.changes}
        warn = [p for p in rules.problems(ctx) if p.key in keys]
        if warn:
            lines.append("")
            for p in warn:
                lines += self.flag_lines("!", p.message, indent=1)
        lines.append(ui.RULE)
        lines.append(" What will happen")
        for i, s in enumerate(plan.steps, 1):
            lines.append(ui.fit(f"   {i}  {s.title:<20} {s.detail}", ui.WIDTH))
        if plan.restarts_sync:
            conns = ctx.host.sync_connections()
            if conns:
                lines.append("")
                lines += ui.wrap(f"Restarting wsi-sync closes {conns} open live-sync "
                                 "connections; viewers reconnect and presenters start "
                                 "their sessions again.")
        lines.append("")
        lines += ui.wrap("If a step fails, the previous wsi.env is put back and the services "
                         "restarted.")
        lines.append(ui.RULE)
        lines += ui.keys_line("[y] apply now", "[e] edit", "[d] discard changes", "[b] back")
        return lines

    def run_plan(self, plan: apply.Plan, title: str, pause: bool = True) -> bool:
        term = self.term
        self.show([""] + ui.header(term, [title]))

        def report(name: str, ok: bool, detail: str) -> None:
            tag = term.green("[ ok ]") if ok else term.red("[FAIL]")
            term.line(f" {tag}  " + ui.fit(f"{name:<20} {detail}".rstrip(), ui.WIDTH - 9))

        def before_install() -> None:
            term.line(" install.sh is running; its own messages follow.")
            term.line("")

        old = signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            out = apply.execute(self.ctx, plan, report, before_install)
        finally:
            signal.signal(signal.SIGINT, old)
        term.line("")
        if out.ok:
            n = len(plan.changes)
            self.say(f"Done. {'All ' + str(n) + ' changes are' if n != 1 else 'The change is'} "
                     "in effect.")
            if out.backup:
                term.line(" To undo:  sudo tesseractl config undo")
        else:
            for ln in out.lines:
                term.line(" " + ln if not ln.startswith(" ") else ln)
        term.line("")
        if pause:
            self.pause()
        return out.ok

    # --- update, maintenance, tools ------------------------------------------------------
    def update_screen(self) -> None:
        snap = self.snapshot(check_latest=True)
        if snap.latest is None:
            self.say("Could not reach the release server to look for a new release.")
            self.pause()
            return
        if not snap.update_available:
            self.say(f"Tessera {snap.installed or ''} is the latest release.")
            self.pause()
            return
        info = update.release_info(self.ctx, snap.latest)
        while True:
            checks = update.prechecks(snap)
            self.show(update.screen(self.term, snap, info, checks))
            self.show(ui.keys_line("[u] update now", "[r] check again", "[b] back"))
            ans = self.term.ask(" > ")
            if _back(ans):
                return
            if ans.lower() == "r":
                snap = self.snapshot(check_latest=True)
                continue
            if ans.lower() != "u":
                continue
            if any(c.level == "fail" for c in checks):
                self.say("Fix the [FAIL] items first.")
                continue
            if self.ctx.pending_keys():
                self.say("Apply or discard the unsaved settings changes first "
                         "(Settings > [s]).")
                continue
            if not self.term.confirm(f" Update to {snap.latest} now?"):
                continue
            rc = update.run_update(self.ctx)
            if rc == 0:
                self.say("Update finished. Showing the status with the new version.")
                update.reexec_status(self.ctx)
                return
            self.say(f"The update did not finish (exit {rc}). update.sh's messages above "
                     "say what happened and whether it rolled back.")
            self.pause()
            return

    def maintenance_menu(self) -> None:
        ctx = self.ctx
        while True:
            lines = ui.header(self.term, ["Maintenance"])
            for key, name, desc in maintenance.ITEMS:
                lines.append(ui.fit(f"   {key}  {name:<30} {desc}", ui.WIDTH))
            lines += ["", "   b  Back", ""]
            self.show(lines)
            ans = self.term.ask(f" Select [1-{len(maintenance.ITEMS)}, b] > ")
            if _back(ans):
                return
            out: list[str] = []
            if ans == "1":
                out = maintenance.tile_cache_status(ctx)
            elif ans == "2":
                if self.term.confirm(" Clear the whole tile cache?"):
                    out = maintenance.clear_tile_cache(ctx)
            elif ans == "3":
                if self.term.confirm(" Restart wsi-app now?", default=True):
                    out = maintenance.restart(ctx, "app")
            elif ans == "4":
                conns = ctx.host.sync_connections()
                note = f" ({status.connections_text(conns)})" if conns else ""
                if self.term.confirm(f" Restart wsi-sync now{note}?"):
                    out = maintenance.restart(ctx, "sync")
            elif ans == "5":
                out = maintenance.logs(ctx)
            elif ans == "6":
                out = maintenance.nginx_test(ctx)
            elif ans == "7":
                self.undo()
                continue
            else:
                continue
            self.show([""] + out + [""])
            self.pause()

    def undo(self) -> None:
        plan, src = apply.undo_plan(self.ctx)
        if plan is None:
            self.say("There is no earlier wsi.env from tesseractl to go back to.")
            self.pause()
            return
        if self.ctx.pending_keys():
            self.say("Apply or discard the unsaved settings changes first.")
            self.pause()
            return
        if plan.empty:
            self.say(f"The newest backup ({src}) is the same as the current settings.")
            self.pause()
            return
        lines = self.review_lines(plan, "Undo")[:-1]
        lines.insert(2, ui.fit(f" Back to {src}", ui.WIDTH))
        self.show(lines)
        if self.term.confirm(" Put these settings back?"):
            self.run_plan(plan, "Undoing the last change")

    def tools_screen(self) -> None:
        lines = ui.header(self.term, ["Optional tools"])
        lines += ui.wrap("Installs and turns on optional host tools: automatic security "
                         "updates (with a 03:00 reboot when one needs it), fail2ban for "
                         "SSH, smartmontools disk health, sysstat history, goaccess, and "
                         "htop, ncdu, jq, tmux. Running it again is safe; existing "
                         "configuration files are kept.")
        lines += ["", " Runs: infra/install-ops-tools.sh", ui.RULE]
        self.show(lines)
        if self.term.confirm(" Install them now?"):
            rc = self.ctx.host.stream(self.ctx.host.script("install-ops-tools.sh"))
            self.say("Done." if rc == 0 else f"install-ops-tools.sh exited with {rc}.")
            self.pause()


class Cancel:
    """Returned by the prompts when the operator backs out."""


def cloudflare_keys(team: str) -> Optional[int]:
    try:
        with urllib.request.urlopen(f"https://{team}/cdn-cgi/access/certs",  # noqa: S310
                                    timeout=6) as resp:
            data = json.load(resp)
        return len(data.get("keys", []))
    except Exception:
        return None


def shared_domain(ctx: Context) -> Optional[str]:
    """The parent domain of the public and LAN hostnames, when the LAN route
    is on and they share one (wsi.example.org + lan.example.org -> example.org)."""
    lan = ctx.raw("WSI_LAN_HOST")
    pub = ctx.raw("WSI_PUBLIC_BASE_URL")
    if not lan or not pub:
        return None
    pub_host = re.sub(r"^https?://", "", pub).split(":")[0].split("/")[0]
    a, b = pub_host.split("."), lan.split(".")
    common = []
    while a and b and a[-1] == b[-1]:
        common.insert(0, a.pop())
        b.pop()
    return ".".join(common) if len(common) >= 2 else None


# --- command line -----------------------------------------------------------------------

def find_setting(schema: Schema, name: str) -> Optional[Setting]:
    if name in schema.settings:
        return schema.settings[name]
    for key, st in schema.settings.items():
        if key.lower() == name.lower() or key.lower() == f"host:{name.lower()}":
            return st
    return None


def cmd_status(app: App, args) -> int:
    app.offline = args.offline
    snap = app.snapshot(check_latest=not args.offline)
    lines = status.screen(app.term, app.ctx, snap)
    app.show(lines)
    return snap.exit_code() if args.check else 0


def cmd_config(app: App, args) -> int:
    ctx, term = app.ctx, app.term
    schema = ctx.schema
    if args.action == "list":
        tier = args.tier or ("protected" if args.all else "advanced")
        for g in schema.ordered_groups():
            rows = []
            for st in g.settings:
                if _rank(st.tier) > _rank(tier) and not args.changed:
                    continue
                if args.changed and not ctx.changed_from_default(st.key):
                    continue
                flag = "*" if ctx.changed_from_default(st.key) else " "
                rows.append(f"  {flag} {ui.pad(st.key, 40)} "
                            f"{ui.fit(display(st, ctx.current.get(st.key)), 34)}")
            if rows:
                term.line(f"{g.label}  [{g.id}]")
                term.show(rows)
        return 0
    if args.action == "open":
        g = schema.groups.get(args.name)
        if g is None:
            matches = [x for x in schema.groups.values()
                       if args.name.lower() in x.label.lower()]
            g = matches[0] if len(matches) == 1 else None
        if g is None:
            term.line(f"No group '{args.name}'. Groups: " + ", ".join(schema.groups))
            return 2
        app.view = "protected"
        app.group_screen(g)
        return finish_pending(app, args)
    if args.action == "undo":
        plan, src = apply.undo_plan(ctx)
        if plan is None or plan.empty:
            term.line("Nothing to undo." if plan is None else
                      f"The newest backup ({src}) matches the current settings.")
            return 0
        app.show(app.review_lines(plan, "Undo")[:-1])
        if not args.yes and not term.confirm(" Put these settings back?"):
            return 1
        return 0 if app.run_plan(plan, "Undoing the last change", pause=False) else 1
    st = find_setting(schema, args.key)
    if st is None:
        term.line(f"Unknown setting: {args.key}")
        return 2
    if args.action == "get":
        raw = ctx.current.get(st.key)
        src = "wsi.env" if raw is not None and not st.is_host else (
            "host" if st.is_host and raw is not None else "default")
        term.line(f"{st.key}  {display(st, raw)}  ({src})")
        return 0
    if st.read_only:
        term.line(f"{st.key} is read only here: {st.help}")
        return 1
    if st.type == "secret":
        term.line(f"{st.key} is generated, not typed or removed here. Use: "
                  f"sudo tesseractl config open {st.group}")
        return 1
    if st.source == "tile_cache" and args.action == "reset":
        term.line("The tile cache size has no default to go back to; set a size instead.")
        return 1
    if args.action == "set":
        try:
            new = parse_input(st, args.value, ctx.data_dir)
        except InputError as exc:
            term.line(f"{st.key}: {exc}")
            return 2
    else:
        new = None
    if st.protect == "danger" and app.widens(st, new) and not args.yes:
        term.show([term.red(ln) for ln in ui.wrap(st.danger_on)])
        if not term.type_to_confirm(st.key):
            return 1
    ctx.set(st.key, new)
    if not ctx.pending_keys():
        term.line(f"{st.key} is already {display(st, new)}.")
        return 0
    return finish_pending(app, args)


def finish_pending(app: App, args) -> int:
    ctx, term = app.ctx, app.term
    plan = apply.build_plan(ctx)
    if plan.empty:
        return 0
    app.show(app.review_lines(plan)[:-1])
    if not args.yes and not term.confirm(" Apply now?"):
        term.line(" Not applied.")
        return 1
    return 0 if app.run_plan(plan, "Applying", pause=False) else 1


def cmd_update(app: App, args) -> int:
    snap = app.snapshot(check_latest=True)
    if not args.yes:
        app.update_screen()
        return 0
    if not snap.update_available:
        app.term.line(f"Tessera {snap.installed or ''} is up to date."
                      if snap.latest else "Could not reach the release server.")
        return 0 if snap.latest else 1
    checks = update.prechecks(snap)
    app.show([update.check_line(app.term, c) for c in checks])
    if any(c.level == "fail" for c in checks):
        return 1
    rc = update.run_update(app.ctx)
    if rc == 0:
        update.reexec_status(app.ctx)
    return rc


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tesseractl",
                                description="Set up and control this Tessera server.")
    p.add_argument("--plain", action="store_true", help="no colour")
    sub = p.add_subparsers(dest="command")
    s = sub.add_parser("status", help="services, version and settings check")
    s.add_argument("--check", action="store_true",
                   help="exit 1 when settings need attention, 2 when a service is down")
    s.add_argument("--offline", action="store_true", help="do not look for a new release")
    c = sub.add_parser("config", help="list, show or change settings")
    csub = c.add_subparsers(dest="action", required=True)
    cl = csub.add_parser("list", help="settings and their values")
    cl.add_argument("--all", action="store_true", help="include Expert and Protected")
    cl.add_argument("--tier", choices=TIERS)
    cl.add_argument("--changed", action="store_true", help="only the changed ones")
    cg = csub.add_parser("get", help="one setting")
    cg.add_argument("key")
    cs = csub.add_parser("set", help="change one setting and apply it")
    cs.add_argument("key")
    cs.add_argument("value")
    cs.add_argument("--yes", action="store_true", help="apply without asking")
    cr = csub.add_parser("reset", help="put one setting back to its default and apply")
    cr.add_argument("key")
    cr.add_argument("--yes", action="store_true")
    cu = csub.add_parser("undo", help="put the previous wsi.env back and apply it")
    cu.add_argument("--yes", action="store_true")
    co = csub.add_parser("open", help="the screen for one group")
    co.add_argument("name")
    co.add_argument("--yes", action="store_true")
    u = sub.add_parser("update", help="update to the latest release")
    u.add_argument("--yes", action="store_true", help="update without the screen")
    sub.add_parser("maintenance", help="tile cache, restarts, logs, undo")
    sub.add_parser("tools", help="install the optional host tools")
    return p


def make_app(args, host: Optional[Host] = None, term: Optional[ui.Term] = None) -> App:
    schema = Schema.load()
    host = host or Host(Paths.from_environment(REPO))
    ctx = Context.load(schema, host)
    term = term or ui.Term(color=False if args.plain else None)
    return App(ctx, term)


def main(argv: Optional[list[str]] = None, host: Optional[Host] = None,
         term: Optional[ui.Term] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        app = make_app(args, host, term)
    except PermissionError as exc:
        print(f"tesseractl: cannot read {exc.filename}: run it with sudo.", file=sys.stderr)
        return 1
    cmd = args.command
    if cmd is None:
        return app.main_menu()
    if cmd == "status":
        return cmd_status(app, args)
    if cmd == "config":
        return cmd_config(app, args)
    if cmd == "update":
        return cmd_update(app, args)
    if cmd == "maintenance":
        app.maintenance_menu()
        return 0
    if cmd == "tools":
        app.tools_screen()
        return 0
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\n Cancelled.")
        sys.exit(130)
