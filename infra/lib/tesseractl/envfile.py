"""Reading /etc/wsi/wsi.env the way systemd's EnvironmentFile= does, and
finding the ways a hand-edited file goes wrong.

systemd: a line whose first non-blank character is '#' or ';' is a comment;
``KEY = value`` tolerates blanks around '='; a value wrapped in matching
quotes loses them; a '#' anywhere else is part of the value (so
``KEY=4 # note`` hands the service "4 # note"); the last assignment of a key
wins. Writing goes through infra/lib/envfile_set.py, shared with
set-workers.sh, set-cache-size.sh and sync-from.sh.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from .schema import Schema, validate_raw

_ASSIGN_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*?)[ \t]*$")


@dataclass
class Assignment:
    key: str
    value: str
    lineno: int


@dataclass
class Issue:
    """Something in the file to look at. ``key`` None: the whole file."""
    key: Optional[str]
    message: str
    lineno: Optional[int] = None


@dataclass
class EnvFile:
    path: str
    lines: list[str] = field(default_factory=list)
    assignments: list[Assignment] = field(default_factory=list)
    crlf: bool = False
    exists: bool = True

    @classmethod
    def load(cls, path: str) -> "EnvFile":
        p = Path(path)
        if not p.exists():
            return cls(path=path, exists=False)
        text = p.read_text(encoding="utf-8", errors="replace")
        return cls.parse(path, text)

    @classmethod
    def parse(cls, path: str, text: str) -> "EnvFile":
        ef = cls(path=path, lines=text.splitlines(keepends=True))
        ef.crlf = "\r\n" in text
        for n, raw_line in enumerate(ef.lines, start=1):
            line = raw_line.rstrip("\r\n").lstrip()
            if not line or line[0] in "#;":
                continue
            m = _ASSIGN_RE.match(line.rstrip("\r"))
            if not m:
                continue
            value = m.group(2)
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            ef.assignments.append(Assignment(m.group(1), value, n))
        return ef

    def values(self) -> dict[str, str]:
        """Each key's value in force: the last assignment wins."""
        out: dict[str, str] = {}
        for a in self.assignments:
            out[a.key] = a.value
        return out

    def get(self, key: str) -> Optional[str]:
        return self.values().get(key)

    def issues(self, schema: Schema) -> list[Issue]:
        found: list[Issue] = []
        if not self.exists:
            return [Issue(None, f"{self.path} does not exist")]
        if self.crlf:
            found.append(Issue(None, "the file has Windows (CRLF) line endings"))
        data_dir = self.get("DATA_DIR") or "/var/lib/wsi"
        seen: dict[str, list[int]] = {}
        for a in self.assignments:
            seen.setdefault(a.key, []).append(a.lineno)
        for key, lines in seen.items():
            if len(lines) > 1:
                where = ", ".join(str(n) for n in lines)
                found.append(Issue(key, f"set {len(lines)} times (lines {where}); "
                                        "the last one wins", lines[-1]))
        for n, raw_line in enumerate(self.lines, start=1):
            line = raw_line.rstrip("\r\n").lstrip()
            if not line or line[0] in "#;":
                continue
            if not _ASSIGN_RE.match(line):
                found.append(Issue(None, "not a KEY=value line", n))
        for a in self.assignments:
            if re.search(r"\s#", a.value):
                found.append(Issue(a.key, "a note after the value: systemd keeps "
                                          "'#' and what follows as part of it", a.lineno))
                continue
            st = schema.settings.get(a.key)
            if st is None:
                found.append(Issue(a.key, "not a Tessera setting (a typo?)", a.lineno))
                continue
            if a.value == "" and st.type not in ("secret", "string", "path"):
                continue
            problem = validate_raw(st, a.value, data_dir)
            if problem and a is self._last(a.key):
                found.append(Issue(a.key, problem, a.lineno))
        return found

    def _last(self, key: str) -> Optional[Assignment]:
        last = None
        for a in self.assignments:
            if a.key == key:
                last = a
        return last
