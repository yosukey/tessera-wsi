"""Terminal output and input for tesseractl.

Every screen is a list of lines built here and printed at once. The rules
that keep the screens usable over SSH and copyable into a support request:

- at most 80 columns (``WIDTH``), checked by the tests for every screen;
- ASCII only on the layout: box-drawing characters, arrows, multiplication
  signs and bullets are "ambiguous width" in East Asian locales and push the
  columns out of line there;
- colour is a help, never the only signal: tiers, flags and states are always
  written out as text, and NO_COLOR, ``--plain`` or a non-terminal output
  drop the colour without changing a single character of the text.

Input is a number or a single letter followed by Enter -- no arrow keys -- so
a session can be driven from a pipe (as the tests do) and pasted verbatim.
"""
from __future__ import annotations

import os
import sys
from typing import Callable, Iterable, Optional, Sequence

WIDTH = 80
RULE = "-" * WIDTH

# ANSI SGR codes per style name. Applied only when colour is on.
_STYLES = {
    "bold": "1",
    "dim": "2;37",
    "red": "1;31",
    "green": "32",
    "yellow": "33",
    "cyan": "1;36",
    "blue": "34",
}


class Term:
    """Where screens go and answers come from.

    ``out`` and ``ask`` are injectable so tests can capture the screens and
    script the answers."""

    def __init__(self, color: Optional[bool] = None,
                 out: Callable[[str], None] | None = None,
                 reader: Callable[[str], str] | None = None) -> None:
        if color is None:
            color = (sys.stdout.isatty() and "NO_COLOR" not in os.environ
                     and os.environ.get("TERM", "") != "dumb")
        self.color = color
        self._out = out or (lambda s: print(s, flush=True))
        self._reader = reader or input

    # --- styling --------------------------------------------------------
    def style(self, text: str, name: str) -> str:
        if not self.color or not text:
            return text
        return f"\033[{_STYLES[name]}m{text}\033[0m"

    def bold(self, t: str) -> str: return self.style(t, "bold")
    def dim(self, t: str) -> str: return self.style(t, "dim")
    def red(self, t: str) -> str: return self.style(t, "red")
    def green(self, t: str) -> str: return self.style(t, "green")
    def yellow(self, t: str) -> str: return self.style(t, "yellow")
    def cyan(self, t: str) -> str: return self.style(t, "cyan")
    def blue(self, t: str) -> str: return self.style(t, "blue")

    def tier(self, tier: str, text: Optional[str] = None) -> str:
        """A tier name in its colour: Basic bold, Expert dim, Protected yellow."""
        text = TIER_LABEL[tier] if text is None else text
        return {"basic": self.bold, "advanced": lambda s: s,
                "expert": self.dim, "protected": self.yellow}[tier](text)

    def flag(self, flag: str) -> str:
        return {"*": self.cyan, "!": self.red}.get(flag, lambda s: s)(flag)

    # --- output ---------------------------------------------------------
    def show(self, lines: Iterable[str]) -> None:
        for line in lines:
            self._out(line)

    def line(self, text: str = "") -> None:
        self._out(text)

    # --- input ----------------------------------------------------------
    def ask(self, prompt: str) -> Optional[str]:
        """One answer, stripped; None at end of input (Ctrl-D or a closed pipe),
        which every caller treats as "back" / "cancel"."""
        try:
            return self._reader(prompt).strip()
        except EOFError:
            self._out("")
            return None

    def confirm(self, prompt: str, default: bool = False) -> bool:
        hint = "[Y/n]" if default else "[y/N]"
        ans = self.ask(f"{prompt} {hint} > ")
        if ans is None:
            return False
        if ans == "":
            return default
        return ans.lower() in ("y", "yes")

    def type_to_confirm(self, word: str, what: str = "the key name") -> bool:
        self.line(f" To continue, type {what} ({word}), or press Enter to cancel.")
        ans = self.ask(" > ")
        return ans == word


TIER_LABEL = {"basic": "Basic", "advanced": "Advanced",
              "expert": "Expert", "protected": "Protected"}


# --- layout helpers ------------------------------------------------------

def fit(text: str, width: int) -> str:
    """``text`` cut to ``width`` columns, with "..." when it was cut."""
    if len(text) <= width:
        return text
    if width <= 3:
        return text[:width]
    return text[: width - 3] + "..."


def pad(text: str, width: int) -> str:
    return fit(text, width).ljust(width)


def header(term: Term, crumbs: Sequence[str], right: str = "") -> list[str]:
    """The title line (breadcrumb, right-aligned note) and the rule under it."""
    title = " > ".join(["tesseractl", *crumbs])
    room = WIDTH - len(right) - 1 if right else WIDTH
    title = fit(title, max(room, 20))
    gap = WIDTH - len(title) - len(right)
    line = term.bold(title) + (" " * gap + right if right else "")
    return [line, RULE]


def wrap(text: str, width: int = WIDTH - 2, indent: str = " ") -> list[str]:
    """Word-wrap plain text into lines of at most ``width`` + indent columns."""
    words = text.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        if not cur:
            cur = w
        elif len(cur) + 1 + len(w) <= width - len(indent) + 1:
            cur += " " + w
        else:
            lines.append(indent + cur)
            cur = w
    if cur:
        lines.append(indent + cur)
    return [fit(line, WIDTH) for line in lines]


def labelled(label: str, text: str, label_width: int = 10) -> list[str]:
    """" Applies   restart wsi-app ..." with continuation lines under the text."""
    head = " " + label.ljust(label_width)
    body = wrap(text, width=WIDTH - len(head) - 1, indent="")
    if not body:
        return [head.rstrip()]
    return [fit(head + body[0], WIDTH)] + [fit(" " * len(head) + b, WIDTH) for b in body[1:]]


def keys_line(*items: str) -> list[str]:
    """Key hints ("[d] +Advanced  [q] quit"), wrapped at 80 columns."""
    lines: list[str] = []
    cur = ""
    for item in items:
        cand = f"{cur}  {item}" if cur else f" {item}"
        if len(cand) > WIDTH and cur:
            lines.append(cur)
            cur = f" {item}"
        else:
            cur = cand
    if cur:
        lines.append(cur)
    return lines


def plain(text: str) -> str:
    """``text`` with ANSI colour codes removed (for width checks and copies)."""
    out = []
    i = 0
    while i < len(text):
        if text[i] == "\033":
            j = text.find("m", i)
            if j == -1:
                break
            i = j + 1
            continue
        out.append(text[i])
        i += 1
    return "".join(out)


# --- formatting of values --------------------------------------------------

_BYTE_UNITS = ("B", "KiB", "MiB", "GiB", "TiB", "PiB")


def fmt_bytes(n: int) -> str:
    """8589934592 -> "8 GiB", 2621440 -> "2.5 MiB", 0 -> "0 B"."""
    v = float(n)
    i = 0
    while v >= 1024 and i < len(_BYTE_UNITS) - 1:
        v /= 1024
        i += 1
    if i == 0:
        return f"{int(n)} B"
    text = f"{v:.1f}".rstrip("0").rstrip(".")
    return f"{text} {_BYTE_UNITS[i]}"


def fmt_seconds(s: float) -> str:
    """5400 -> "90 min", 86400 -> "24 h", 45 -> "45 s", 0.2 -> "0.2 s"."""
    if s != int(s):
        return f"{s:g} s"
    s = int(s)
    if s >= 2 * 86400 and s % 86400 == 0:
        return f"{s // 86400} d"
    if s >= 3600 and s % 3600 == 0:
        return f"{s // 3600} h"
    if s >= 60 and s % 60 == 0:
        if s < 3 * 3600:
            return f"{s // 60} min"
        return f"{s // 3600} h {s % 3600 // 60} min"
    if s >= 60:
        return f"{s // 60} min {s % 60} s"
    return f"{s} s"


def fmt_ms(ms: int) -> str:
    if ms % 1000 == 0:
        return fmt_seconds(ms // 1000)
    return f"{ms} ms"
