"""The settings catalogue (schema.json) and the value types it uses.

A *setting* is one key of /etc/wsi/wsi.env (or one of two host settings
kept elsewhere, ``host:*``). Each belongs to exactly one *group* -- the unit
tesseractl shows, edits, checks and applies together -- and has a *tier*
saying how often it needs touching.

Values are handled as the raw strings written in wsi.env. ``parse_input``
turns what an operator types ("32G", "90m", "on") into that raw form, and
``display`` turns a raw value back into something readable ("32 GiB",
"90 min", "on").
"""
from __future__ import annotations

import ipaddress
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit

from . import ui

SCHEMA_PATH = Path(__file__).with_name("schema.json")
TIERS = ("basic", "advanced", "expert", "protected")
TIER_RANK = {t: i for i, t in enumerate(TIERS)}

TRUE_WORDS = ("1", "true", "yes", "on")
FALSE_WORDS = ("0", "false", "no", "off")


@dataclass
class Setting:
    key: str
    group: str
    tier: str
    type: str
    label: str
    help: str
    default: Optional[str] = None
    default_label: Optional[str] = None
    apply: tuple[str, ...] = ()
    apply_raise: tuple[str, ...] = ()
    protect: Optional[str] = None          # secret | fixed | danger | internal
    min: Optional[float] = None
    max: Optional[float] = None
    zero: Optional[str] = None             # what 0 means ("off", "no limit")
    choices: tuple[str, ...] = ()
    unsupported: tuple[str, ...] = ()
    float: bool = False
    unit: Optional[str] = None
    editor: Optional[str] = None
    hidden_in_list: bool = False
    source: Optional[str] = None           # host settings: tile_cache | access_log
    requires: Optional[str] = None
    must_exist: bool = False
    within_data_dir: bool = False
    no_cidr: bool = False
    pattern: Optional[str] = None
    secret_bytes: int = 32
    min_length: int = 0
    regenerate_effects: tuple[str, ...] = ()
    regenerate_keeps: str = ""
    danger_on: str = ""

    @property
    def is_host(self) -> bool:
        return self.key.startswith("host:")

    @property
    def read_only(self) -> bool:
        return self.protect in ("fixed", "internal")


@dataclass
class Group:
    id: str
    category: str
    label: str
    kind: str                              # tuning | feature
    help: str
    see_also: tuple[str, ...] = ()
    dashboard: Optional[str] = None
    settings: list[Setting] = field(default_factory=list)

    @property
    def tier(self) -> str:
        """A group sits at the tier of its most often needed member."""
        return min((s.tier for s in self.settings), key=TIER_RANK.__getitem__)


@dataclass
class Category:
    id: str
    label: str
    groups: list[Group] = field(default_factory=list)


class Schema:
    def __init__(self, data: dict) -> None:
        self.categories: list[Category] = [Category(c["id"], c["label"])
                                           for c in data["categories"]]
        cats = {c.id: c for c in self.categories}
        self.groups: dict[str, Group] = {}
        for g in data["groups"]:
            grp = Group(id=g["id"], category=g["category"], label=g["label"],
                        kind=g["kind"], help=g["help"],
                        see_also=tuple(g.get("see_also", ())),
                        dashboard=g.get("dashboard"))
            self.groups[grp.id] = grp
            cats[grp.category].groups.append(grp)
        self.settings: dict[str, Setting] = {}
        for s in data["settings"]:
            kw = dict(s)
            for k in ("apply", "apply_raise", "choices", "unsupported",
                      "regenerate_effects"):
                if k in kw:
                    kw[k] = tuple(kw[k])
            st = Setting(**kw)
            if st.key in self.settings:
                raise ValueError(f"{st.key} is defined twice")
            self.settings[st.key] = st
            self.groups[st.group].settings.append(st)
        for grp in self.groups.values():
            grp.settings.sort(key=lambda s: TIER_RANK[s.tier])

    @classmethod
    def load(cls, path: Path = SCHEMA_PATH) -> "Schema":
        with open(path, encoding="utf-8") as f:
            return cls(json.load(f))

    def ordered_groups(self) -> list[Group]:
        return [g for c in self.categories for g in c.groups]

    def env_keys(self) -> list[str]:
        return [k for k in self.settings if not k.startswith("host:")]


# --- raw value helpers -------------------------------------------------------

def is_true(raw: Optional[str]) -> bool:
    return raw is not None and raw.strip().lower() in TRUE_WORDS


def as_number(raw: Optional[str]) -> Optional[float]:
    if raw is None:
        return None
    try:
        return float(raw.strip())
    except ValueError:
        return None


def effective(setting: Setting, raw: Optional[str]) -> Optional[str]:
    """The value in force: the raw one when set, else the default."""
    return raw if raw is not None else setting.default


# --- display -------------------------------------------------------------------

def display(setting: Setting, raw: Optional[str]) -> str:
    """How a value reads on screen. ``raw`` None means "not in wsi.env"."""
    if raw is None:
        if setting.default_label:
            return setting.default_label
        if setting.default is None:
            return "not set"
        return display(setting, setting.default)
    if setting.type == "secret":
        return mask(raw)
    v = raw.strip()
    num = as_number(v)
    if num is not None and num == 0 and setting.zero and setting.type != "bool":
        return f"0 ({setting.zero})"
    t = setting.type
    if t == "bool":
        if v.lower() in TRUE_WORDS:
            return "on"
        if v.lower() in FALSE_WORDS:
            return "off"
        return v
    if t == "bytes" and num is not None and num == int(num):
        return ui.fmt_bytes(int(num))
    if t == "seconds" and num is not None:
        return ui.fmt_seconds(num)
    if t == "ms" and num is not None and num == int(num):
        return ui.fmt_ms(int(num))
    if t == "percent" and num is not None:
        return f"{v} %"
    if t == "int" and setting.unit and num is not None:
        return f"{v} {setting.unit}"
    if t in ("list", "extensions", "cidr_list"):
        return ", ".join(p for p in re.split(r"[\s,]+", v) if p)
    if t == "int" and num is not None and abs(num) >= 10000:
        return f"{int(num):,}"
    return v


def mask(raw: str) -> str:
    if not raw:
        return "(empty)"
    tail = raw[-4:] if len(raw) > 8 else ""
    return f"{'*' * 8}{tail} ({len(raw)} chars)"


# --- input -----------------------------------------------------------------

_BYTES_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*([kmgtp]?)(?:i?b)?\s*$", re.I)
_BYTE_MULT = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4, "p": 1024**5}
# longest unit first: "90min" must not stop at "m"
_DUR_RE = re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*(ms|seconds?|secs|sec|s|minutes?|mins|min|m|"
                     r"hours?|hrs|hr|h|days?|d)?", re.I)
_DUR_MULT = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400}
_HOST_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)"
                      r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$")
_NGINX_SIZE_RE = re.compile(r"^\s*([1-9][0-9]{0,14})\s*([kmg]?)(?:i?b)?\s*$", re.I)


class InputError(ValueError):
    """A typed value that cannot be used; the message is shown to the operator."""


def parse_bytes(text: str) -> int:
    m = _BYTES_RE.match(text)
    if not m:
        raise InputError("Enter a size such as 32G, 500M or 17179869184.")
    n = float(m.group(1)) * _BYTE_MULT[m.group(2).lower()]
    if n != int(n) and not m.group(2):
        raise InputError("A plain byte count must be a whole number.")
    return int(round(n))


def parse_duration(text: str, allow_fraction: bool, base_ms: bool = False) -> float:
    """"90m", "1h30m", "45", "0.5s" -> seconds (or milliseconds with base_ms).
    A bare number is in the setting's own unit (seconds, or ms)."""
    t = text.strip().lower().replace(" ", "")
    if not t:
        raise InputError("Enter a duration such as 90m, 2h or 45s.")
    if re.fullmatch(r"[0-9]+(\.[0-9]+)?", t):
        n = float(t)
    else:
        pos = 0
        total = 0.0
        for m in _DUR_RE.finditer(t):
            if m.start() != pos or not m.group(0):
                raise InputError("Enter a duration such as 90m, 2h or 45s.")
            unit = (m.group(2) or "s").lower()
            key = "ms" if unit == "ms" else unit[0]
            if unit.startswith("mi") or unit == "m":
                key = "m"
            total += float(m.group(1)) * _DUR_MULT[key]
            pos = m.end()
        if pos != len(t):
            raise InputError("Enter a duration such as 90m, 2h or 45s.")
        n = total * 1000 if base_ms else total
    if not allow_fraction and n != int(n):
        raise InputError("Use whole seconds." if not base_ms else "Use whole milliseconds.")
    return n


def _num_text(n: float) -> str:
    return str(int(n)) if n == int(n) else f"{n:g}"


def parse_input(setting: Setting, text: str, data_dir: str = "/var/lib/wsi") -> str:
    """The raw wsi.env value for what the operator typed, or InputError."""
    t = setting.type
    text = text.strip()
    if "\n" in text or "\r" in text:
        raise InputError("One line only.")
    if t == "bytes":
        n = parse_bytes(text)
        _check_range(setting, n, ui.fmt_bytes)
        return str(n)
    if t == "nginx_size":
        m = _NGINX_SIZE_RE.match(text)
        if not m:
            raise InputError("Enter a size such as 200g or 500m (k, m or g).")
        return f"{m.group(1)}{m.group(2).lower()}"
    if t in ("seconds", "ms"):
        n = parse_duration(text, setting.float, base_ms=(t == "ms"))
        fmt = ui.fmt_seconds if t == "seconds" else (lambda v: ui.fmt_ms(int(v)))
        _check_range(setting, n, fmt)
        return _num_text(n)
    if t in ("int", "percent"):
        v = text.rstrip("%").strip().replace(",", "").replace("_", "")
        if not re.fullmatch(r"-?[0-9]+", v):
            raise InputError("Enter a whole number.")
        n = int(v)
        _check_range(setting, n, str)
        return str(n)
    if t == "float":
        try:
            n = float(text)
        except ValueError:
            raise InputError("Enter a number.") from None
        _check_range(setting, n, _num_text)
        return _num_text(n)
    if t == "bool":
        low = text.lower()
        if low in TRUE_WORDS:
            return "1"
        if low in FALSE_WORDS:
            return "0"
        raise InputError("Enter on or off.")
    if t == "enum":
        for c in setting.choices:
            if text.lower() == c.lower():
                return c
        if text.isdigit() and 1 <= int(text) <= len(setting.choices):
            return setting.choices[int(text) - 1]
        raise InputError("Choose one of: " + ", ".join(setting.choices))
    if t == "extensions":
        exts = [e.strip().lower() for e in re.split(r"[\s,]+", text) if e.strip()]
        exts = [e if e.startswith(".") else f".{e}" for e in exts]
        bad = [e for e in exts if e in setting.unsupported]
        if bad:
            raise InputError(f"{', '.join(bad)}: multi-file formats are not supported.")
        unknown = [e for e in exts if e not in setting.choices]
        if unknown:
            raise InputError(f"Not a supported slide type: {', '.join(unknown)}")
        if not exts:
            raise InputError("Keep at least one file type.")
        seen: list[str] = []
        for e in exts:
            if e not in seen:
                seen.append(e)
        return ",".join(seen)
    if t == "list":
        items = [p.strip() for p in text.split(",") if p.strip()]
        if not items:
            raise InputError("Enter at least one item, separated by commas.")
        if setting.no_cidr and any("/" in i for i in items):
            raise InputError("Addresses only: ranges (with /) are not supported here.")
        if setting.no_cidr:
            for i in items:
                try:
                    ipaddress.ip_address(i)
                except ValueError:
                    raise InputError(f"{i} is not an IP address.") from None
        _no_hash(",".join(items))
        return ",".join(items)
    if t == "cidr_list":
        items = [p for p in re.split(r"[\s,]+", text) if p]
        if not items:
            raise InputError("Enter at least one address range.")
        for i in items:
            try:
                ipaddress.ip_network(i, strict=False)
            except ValueError:
                raise InputError(f"{i} is not an address or address range.") from None
        return ",".join(items)
    if t == "host":
        h = text.lower().strip().lstrip(".")
        if "://" in h or "/" in h or ":" in h:
            raise InputError("Hostname only: no scheme (https://), port or path.")
        if not _HOST_RE.match(h):
            raise InputError(f"{text} is not a valid hostname.")
        return h
    if t == "url_origin":
        try:
            parts = urlsplit(text)
        except ValueError:
            raise InputError("Enter a URL such as https://wsi.example.org.") from None
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise InputError("Enter a URL such as https://wsi.example.org.")
        try:
            port = parts.port
        except ValueError:
            raise InputError("The port is not a number.") from None
        host = parts.hostname
        if ":" in host:
            host = f"[{host}]"
        origin = f"{parts.scheme}://{host}" + (f":{port}" if port else "")
        return origin
    if t == "tz":
        return parse_timezone(text)
    if t == "path":
        if not text.startswith("/"):
            raise InputError("Enter an absolute path (starting with /).")
        _no_hash(text)
        if " " in text:
            raise InputError("Paths with spaces are not supported here.")
        if setting.within_data_dir:
            norm = str(Path(text))
            dd = str(Path(data_dir))
            if norm != dd and not norm.startswith(dd + "/"):
                raise InputError(f"It must be inside the data folder ({dd}).")
        if setting.must_exist and not Path(text).is_file():
            raise InputError(f"{text} does not exist.")
        return str(Path(text))
    if t == "string":
        if not text:
            raise InputError("Enter a value, or use reset to go back to the default.")
        _no_hash(text)
        if setting.pattern and not re.fullmatch(setting.pattern, text):
            raise InputError("That is not in the expected form.")
        return text
    raise InputError("This setting cannot be typed in.")


def _no_hash(text: str) -> None:
    if "#" in text or '"' in text or "'" in text:
        raise InputError("Quotes and # cannot be used in wsi.env values.")


def _check_range(setting: Setting, n: float, fmt) -> None:
    if setting.min is not None and n < setting.min:
        raise InputError(f"The smallest allowed value is {fmt(setting.min)}.")
    if setting.max is not None and n > setting.max:
        raise InputError(f"The largest allowed value is {fmt(setting.max)}.")


def parse_timezone(text: str) -> str:
    try:
        from zoneinfo import ZoneInfo, available_timezones
    except ImportError:  # pragma: no cover - Python < 3.9
        return text
    zones = available_timezones()
    if text in zones:
        return text
    for z in zones:
        if z.lower() == text.lower():
            return z
    try:
        ZoneInfo(text)
        return text
    except Exception:
        pass
    near = sorted(z for z in zones if text.lower().replace(" ", "_") in z.lower())[:5]
    hint = f" Did you mean: {', '.join(near)}?" if near else ""
    raise InputError(f"{text} is not a time zone name such as Asia/Tokyo.{hint}")


def validate_raw(setting: Setting, raw: str, data_dir: str = "/var/lib/wsi") -> Optional[str]:
    """Why a value already in wsi.env is not usable, or None when it is.

    Lenient where the app is: the app reads "8G" as no number at all and stops
    (or falls back), so a unit suffix is reported; a value this tool would
    have written differently but the app accepts is fine."""
    t = setting.type
    v = raw.strip()
    if t in ("secret", "string") or setting.protect in ("fixed", "internal"):
        return None
    if t == "bytes" or t == "int" or t == "percent" or t == "ms":
        if not re.fullmatch(r"-?[0-9]+", v):
            return f"'{v}' is not a plain whole number (no units such as G or h)"
        return None
    if t == "seconds":
        if not re.fullmatch(r"-?[0-9]+(\.[0-9]+)?", v):
            return f"'{v}' is not a plain number of seconds (no units such as m or h)"
        if not setting.float and "." in v:
            return f"'{v}' is not a whole number of seconds"
        return None
    if t == "bool":
        if v.lower() not in TRUE_WORDS + FALSE_WORDS:
            return f"'{v}' is not on/off (1/0, true/false, yes/no)"
        return None
    try:
        parse_input(setting, v, data_dir)
    except InputError as exc:
        return str(exc).rstrip(".")
    return None
