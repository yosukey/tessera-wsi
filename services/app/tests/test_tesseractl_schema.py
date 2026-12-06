"""infra/lib/tesseractl/schema.json: the catalogue tesseractl shows and edits.

Every setting the code reads must be in it (or tesseractl would call it "not
a Tessera setting"), its defaults must be the code's, and its groups must
hang together. A new environment variable therefore needs a schema entry --
docs/developer-guide.md says so, and these tests catch a missing one."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from .tesseractl_support import LIB  # noqa: F401  (puts infra/lib on sys.path)

from tesseractl.rules import _norm  # noqa: E402
from tesseractl.schema import TIERS, Schema, as_number, is_true, validate_raw  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
APP = ROOT / "services" / "app" / "wsi_app"
EXAMPLE = ROOT / "infra" / "wsi.env.example"
APPLY_TOKENS = {"app", "sync", "install", "nginx_cache", "nginx_reload"}

# Read by the code but not settings an operator puts in wsi.env.
NOT_SETTINGS = {"KUBERNETES_SERVICE_HOST"}
# Defaults the code computes at start (start-wsi-app.sh / wsi-calc.sh), so
# the schema has a label ("Auto") instead of a number.
COMPUTED_DEFAULTS = {"DZI_CACHE_MAX_BYTES"}

_ENV_READ = re.compile(r"(?:getenv|environ\.get|environ\[|\benv_\w+|\b_env\w*)\(?\s*"
                       r"[\"']([A-Z][A-Z0-9_]{2,})[\"']")
_ENV_DEFAULT = re.compile(r"\b(?:env_int|env_int_min|env_float|env_bool|_env_\w+)\(\s*"
                          r"\"([A-Z][A-Z0-9_]+)\"\s*,\s*([^,)]+)")


@pytest.fixture(scope="module")
def schema() -> Schema:
    return Schema.load()


def _code_keys() -> set[str]:
    keys: set[str] = set()
    for p in APP.rglob("*.py"):
        keys |= set(_ENV_READ.findall(p.read_text(encoding="utf-8")))
    return keys - NOT_SETTINGS


def _shell_keys() -> set[str]:
    keys: set[str] = set()
    for p in (ROOT / "infra" / "systemd").glob("*.sh"):
        keys |= set(re.findall(r"\$\{?((?:UVICORN|DZI|WSI_CACHE)_[A-Z_]+)", p.read_text()))
    return keys


def _example_assignments() -> list[tuple[str, str]]:
    text = EXAMPLE.read_text(encoding="utf-8")
    return [(m.group(1), m.group(2))
            for m in re.finditer(r"^#?\s*([A-Z][A-Z0-9_]+)=(.*)$", text, re.M)]


def test_every_key_the_code_reads_is_in_the_schema(schema):
    missing = sorted(_code_keys() - set(schema.settings))
    assert not missing, f"add these to infra/lib/tesseractl/schema.json: {missing}"


def test_every_key_the_start_scripts_read_is_in_the_schema(schema):
    missing = sorted(_shell_keys() - set(schema.settings))
    assert not missing, missing


def test_every_key_in_the_template_is_in_the_schema(schema):
    missing = sorted({k for k, _ in _example_assignments()} - set(schema.settings))
    assert not missing, missing


def test_the_schema_has_no_key_nobody_reads(schema):
    known = _code_keys() | _shell_keys() | {k for k, _ in _example_assignments()}
    extra = sorted(k for k in schema.env_keys() if k not in known and k != "TZ")
    assert not extra, f"no code reads {extra}"


def test_template_values_match_the_schema_defaults(schema):
    for key, value in _example_assignments():
        st = schema.settings[key]
        if st.default is None or not value or " " in value or st.type == "secret":
            continue
        assert _norm(st, value) == _norm(st, st.default), (key, value, st.default)


def test_code_defaults_match_the_schema_defaults(schema):
    checked = 0
    for p in APP.rglob("*.py"):
        for key, expr in _ENV_DEFAULT.findall(p.read_text(encoding="utf-8")):
            if key in COMPUTED_DEFAULTS:
                continue
            try:
                value = eval(expr.strip(), {})  # noqa: S307 - literals from our own source
            except Exception:
                continue
            st = schema.settings[key]
            if isinstance(value, bool):
                assert is_true(st.default) == value, (key, value, st.default)
            else:
                assert as_number(st.default) == float(value), (key, value, st.default)
            checked += 1
    assert checked > 40


def test_groups_hang_together(schema):
    assert len(schema.groups) == 35
    cats = {c.id for c in schema.categories}
    for g in schema.groups.values():
        assert g.settings, f"{g.id} has no settings"
        assert g.category in cats
        assert g.kind in ("tuning", "feature")
        for other in g.see_also:
            assert other in schema.groups, (g.id, other)
            assert other != g.id


def test_every_setting_is_complete(schema):
    for st in schema.settings.values():
        assert st.tier in TIERS
        assert st.label and st.help, st.key
        assert set(st.apply) <= APPLY_TOKENS, st.key
        assert set(st.apply_raise) <= APPLY_TOKENS, st.key
        assert (st.tier == "protected") == (st.protect is not None), st.key
        if st.read_only:
            assert not st.apply, f"{st.key} is read only but applies"
        elif not st.is_host:
            assert st.apply, f"{st.key} says nothing about how it applies"
        if st.type == "secret" and st.protect == "secret":
            assert st.min_length >= 32 and st.regenerate_effects, st.key
        if st.protect == "danger":
            assert st.danger_on, st.key
        if st.type == "enum":
            assert st.choices, st.key
        if st.requires:
            assert st.requires in schema.settings, st.key


def test_defaults_are_valid_values(schema):
    for st in schema.settings.values():
        if st.default is None or st.is_host:
            continue
        assert validate_raw(st, st.default) is None, (st.key, st.default)
        if st.min is not None and as_number(st.default) is not None:
            assert as_number(st.default) >= st.min or st.zero, st.key


def test_tier_counts(schema):
    counts = {t: 0 for t in TIERS}
    for st in schema.settings.values():
        counts[st.tier] += 1
    assert counts == {"basic": 11, "advanced": 35, "expert": 54, "protected": 19}
