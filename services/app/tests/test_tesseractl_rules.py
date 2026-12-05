"""tesseractl: the checks across settings, feature states, presets and the
one-line summaries in the settings list."""
from __future__ import annotations

import pytest

from .tesseractl_support import EXAMPLE_ENV, FakeHost

from tesseractl import rules  # noqa: E402
from tesseractl.rules import Context, access_log_mode  # noqa: E402
from tesseractl.schema import Schema  # noqa: E402

SCHEMA = Schema.load()


@pytest.fixture
def make(tmp_path):
    def _make(extra: str = "", base: str = EXAMPLE_ENV) -> Context:
        host = FakeHost(tmp_path / f"h{len(list(tmp_path.iterdir()))}", base + extra)
        return Context.load(SCHEMA, host)
    return _make


def messages(ctx: Context) -> str:
    return "\n".join(p.message for p in rules.problems(ctx))


def test_a_fresh_install_has_no_problems(make):
    assert rules.problems(make()) == []


@pytest.mark.parametrize("extra,expect", [
    ("WSI_BREAKGLASS_NOAUTH=1\n", "Break-glass is ON"),
    ("ALLOW_ADMIN_REGISTER=true\n", "registration is open"),
    ("WSI_API_DOCS=1\n", "API docs"),
    ("WSI_PROCESS_ROLE=sync\n", "both services would start in the same role"),
    ("DATA_DIR=/srv/wsi\n", "differs from /var/lib/wsi"),
    ("RESTORE_RESTART_CMD=true\n", "RESTORE_RESTART_CMD is set"),
    ("CF_ACCESS_TEAM_DOMAIN=team.cloudflareaccess.com\n", "CF_ACCESS_AUD is missing"),
    ("WSI_SESSION_COOKIE_DOMAIN=example.org\n", "only works with Cloudflare Access"),
    ("UVICORN_WORKERS=4\nUVICORN_WORKERS_PERCENT=50\n", "the count wins"),
    ("WSI_CACHE_FLOOR_BYTES=8589934592\nWSI_CACHE_CEIL_BYTES=1073741824\n", "floor is above"),
    ("WSI_REQUEST_THREADPOOL_TOKENS=200\n", "pool size plus overflow"),
    ("WSI_SETTINGS_REFRESH_SECONDS=0\n", "settings refresh is off"),
    ("WSI_SYNC_MAX_SESSION_AGE_SEC=600\nWSI_SYNC_MAX_SESSION_AGE_WARN_SEC=400\n",
     "more than half"),
    ("WSI_SYNC_PRESENTER_ABSENT_NOTIFY_DELAY_SEC=999\n", "after the reconnect grace"),
    ("WSI_SYNC_WS_RECV_IDLE_TIMEOUT_SEC=1\n", "not above the ping timeout"),
    ("BACKUP_MAX_UPLOAD_BYTES=2000\nBACKUP_MAX_EXTRACT_BYTES=1000\n", "below the upload"),
    ("WSI_ALLOWED_EXTENSIONS=.svs,.ndpi\n", ".szi is not allowed"),
    ("WSI_MAX_UPLOAD_BYTES=8G\n", "not a plain whole number"),
    ("UVICORN_WORKERS=4 # four\n", "note after its value"),
])
def test_problems_are_found(make, extra, expect):
    assert expect in messages(make(extra))


def test_missing_and_short_secrets(make):
    base = "DATA_DIR=/var/lib/wsi\nANALYTICS_HASH_SALT=short\n"
    text = messages(make(base=base))
    assert "JWT_SECRET is empty" in text
    assert "WSI_MFA_KEY is empty" in text
    assert "ANALYTICS_HASH_SALT is shorter" in text


def test_problems_look_at_pending_changes(make):
    ctx = make()
    ctx.set("WSI_BREAKGLASS_NOAUTH", "1")
    assert "Break-glass is ON" in messages(ctx)
    ctx.discard()
    assert rules.problems(ctx) == []


def test_feature_states(make):
    assert rules.feature_state(make(), "cf_access") == "off"
    assert rules.feature_state(make("CF_ACCESS_AUD=x\n"), "cf_access") == "incomplete"
    on = make("CF_ACCESS_AUD=x\nCF_ACCESS_TEAM_DOMAIN=t.cloudflareaccess.com\n")
    assert rules.feature_state(on, "cf_access") == "on"
    assert rules.feature_state(make("WSI_LAN_HOST=lan.example.org\n"), "lan_direct") == "on"
    assert rules.feature_state(make("WSI_BREAKGLASS_NOAUTH=yes\n"), "breakglass") == "on"


def test_turning_a_feature_off_clears_its_keys(make):
    ctx = make("WSI_LAN_HOST=lan.example.org\nWSI_LAN_PROBE_TIMEOUT_MS=5000\n")
    for k, v in rules.feature_disable_changes("lan_direct").items():
        ctx.set(k, v)
    assert rules.feature_state(ctx, "lan_direct") == "off"
    assert sorted(ctx.pending_keys()) == ["WSI_LAN_HOST", "WSI_LAN_PROBE_TIMEOUT_MS"]


def test_presets(make):
    ctx = make()
    assert rules.current_preset(ctx, "sync_lifetime") == "Class (90 min)"
    ctx.set("WSI_SYNC_MAX_SESSION_AGE_SEC", "10800")
    assert rules.current_preset(ctx, "sync_lifetime") == "Long lab (3 h)"
    ctx.set("WSI_SYNC_MAX_SESSION_AGE_SEC", "4000")
    assert rules.current_preset(ctx, "sync_lifetime") == "Custom"
    assert rules.current_preset(make("WSI_CACHE_RAM_FRACTION=50\n"), "workers_memory") \
        == "Shared server"
    # a value equal to the default counts as the default preset
    assert rules.current_preset(make("WSI_SYNC_MAX_SESSION_AGE_SEC=5400\n"),
                                "sync_lifetime") == "Class (90 min)"


def test_changed_from_default(make):
    ctx = make("JWT_TTL_SECONDS=86400\nDZI_CACHE_SIZE=12\n")
    assert not ctx.changed_from_default("JWT_TTL_SECONDS")       # set, but the default
    assert ctx.changed_from_default("DZI_CACHE_SIZE")
    assert not ctx.changed_from_default("JWT_SECRET")            # secrets never count
    assert not ctx.changed_from_default("host:tile_cache_max_size")
    ctx.host.paths.tile_cache_size.write_text("200g\n")
    assert ctx.changed_from_default("host:tile_cache_max_size")


def test_setting_a_value_back_drops_the_pending_change(make):
    ctx = make("DZI_CACHE_SIZE=12\n")
    ctx.set("DZI_CACHE_SIZE", "8")
    assert ctx.pending_keys() == ["DZI_CACHE_SIZE"]
    ctx.set("DZI_CACHE_SIZE", "12")
    assert ctx.pending_keys() == []


def test_empty_values_count_as_unset(make):
    ctx = make("WSI_PUBLIC_BASE_URL=\n")
    assert not ctx.is_set("WSI_PUBLIC_BASE_URL")


def test_host_settings_are_read(make):
    ctx = make()
    host = ctx.host
    assert ctx.current["host:access_log"] == "default"
    host.paths.nginx_site.parent.mkdir(parents=True, exist_ok=True)
    host.paths.nginx_site.write_text("proxy_cache_path /var/cache/nginx/wsi levels=1:2\n"
                                     "    keys_zone=wsi:64m max_size=150g inactive=30d;\n")
    assert rules.read_host_settings(host)["host:tile_cache_max_size"] == "150g"
    host.paths.tile_cache_size.write_text("200g\n")
    assert rules.read_host_settings(host)["host:tile_cache_max_size"] == "200g"


def test_access_log_modes(tmp_path):
    p = tmp_path / "snippet.conf"
    assert access_log_mode(p) == "default"
    p.write_text("# header\naccess_log off;\n")
    assert access_log_mode(p) == "off"
    p.write_text("access_log /var/log/nginx/access.log wsi_combined;\n")
    assert access_log_mode(p) == "default"
    p.write_text("access_log syslog:server=10.0.0.1 combined;\n")
    assert access_log_mode(p) == "custom"


def test_every_group_has_a_summary(make):
    ctx = make()
    for g in SCHEMA.ordered_groups():
        text = rules.summary(ctx, g)
        assert text and len(text) <= 31, (g.id, text)


def test_workers_sizing_follows_pending_changes(make):
    ctx = make()
    assert rules.sizing_text(*rules.sizing(ctx)) == "4 workers x 6 GiB slide cache"
    ctx.set("UVICORN_WORKERS", "6")
    assert rules.sizing_text(*rules.sizing(ctx)) == "6 workers x 4 GiB slide cache"
    assert rules.workers_mode(ctx) == "fixed"
