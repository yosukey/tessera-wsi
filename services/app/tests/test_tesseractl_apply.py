"""tesseractl's Review & apply: the steps a set of changes needs, the order
they run in, and the roll-back when one fails."""
from __future__ import annotations

import os

import pytest

from .tesseractl_support import EXAMPLE_ENV, FakeHost

from tesseractl import apply  # noqa: E402
from tesseractl.rules import Context  # noqa: E402
from tesseractl.schema import Schema  # noqa: E402

SCHEMA = Schema.load()


@pytest.fixture
def ctx(tmp_path):
    return Context.load(SCHEMA, FakeHost(tmp_path, EXAMPLE_ENV + "DZI_CACHE_SIZE=8\n"))


def steps(ctx: Context) -> list[str]:
    return [s.id for s in apply.build_plan(ctx).steps]


def run(ctx: Context) -> tuple[apply.Outcome, list[tuple]]:
    reports: list[tuple] = []
    out = apply.execute(ctx, apply.build_plan(ctx), lambda *a: reports.append(a))
    return out, reports


def test_only_the_needed_steps(ctx):
    ctx.set("DZI_CACHE_SIZE", "12")
    assert steps(ctx) == ["backup", "write", "restart_app", "health"]
    ctx.set("WSI_SYNC_MAX_SESSION_AGE_SEC", "10800")
    assert steps(ctx) == ["backup", "write", "restart_app", "restart_sync", "health"]
    assert apply.build_plan(ctx).restarts_sync


def test_install_replaces_the_restarts(ctx):
    ctx.set("JWT_TTL_SECONDS", "43200")
    ctx.set("WSI_PUBLIC_BASE_URL", "https://wsi.example.org")
    assert steps(ctx) == ["backup", "write", "install"]


def test_raising_the_upload_limit_reruns_install_but_lowering_does_not(ctx):
    ctx.set("WSI_MAX_UPLOAD_BYTES", str(32 * 1024**3))
    assert "install" in steps(ctx)
    ctx.set("WSI_MAX_UPLOAD_BYTES", str(4 * 1024**3))
    assert "install" not in steps(ctx) and "restart_app" in steps(ctx)


def test_host_settings_need_no_wsi_env_write(ctx):
    ctx.set("host:tile_cache_max_size", "200g")
    ctx.set("host:access_log", "off")
    assert steps(ctx) == ["tile_cache", "access_log"]


def test_a_successful_apply(ctx):
    host = ctx.host
    ctx.set("DZI_CACHE_SIZE", "12")
    ctx.set("WSI_PUBLIC_BASE_URL", None)
    ctx.set("WSI_UPDATE_CHECK", "0")
    out, reports = run(ctx)
    assert out.ok and not out.lines
    text = host.paths.env.read_text()
    assert "DZI_CACHE_SIZE=12\n" in text and "DZI_CACHE_SIZE=8" not in text
    assert "# Set by tesseractl\nWSI_UPDATE_CHECK=0\n" in text
    assert host.restarts() == ["wsi-app.service"]
    assert all(ok for _, ok, _ in reports)
    # the backup is the file as it was, private to root
    backup = out.backup
    assert backup.read_text() == EXAMPLE_ENV + "DZI_CACHE_SIZE=8\n"
    assert (backup.stat().st_mode & 0o777) == 0o600
    assert (host.paths.env_backups.stat().st_mode & 0o777) == 0o700
    # the file keeps its mode, and the context now reads the new values
    assert (host.paths.env.stat().st_mode & 0o777) == 0o600
    assert ctx.current["DZI_CACHE_SIZE"] == "12" and not ctx.pending


def test_resetting_comments_the_line_out(ctx):
    ctx.set("DZI_CACHE_SIZE", None)
    out, _ = run(ctx)
    assert out.ok
    assert "#DZI_CACHE_SIZE=8\n" in ctx.host.paths.env.read_text()
    assert "DZI_CACHE_SIZE" not in ctx.current


def test_a_failed_health_check_rolls_back(ctx):
    host = ctx.host
    before = host.paths.env.read_text()
    host.healthy_after["wsi-app.service"] = False
    ctx.set("DZI_CACHE_SIZE", "12")
    out, reports = run(ctx)
    assert not out.ok and out.rolled_back is False   # health still fails after roll-back
    assert host.paths.env.read_text() == before
    assert host.restarts() == ["wsi-app.service", "wsi-app.service"]
    assert [r[0] for r in reports][-1] == "Roll back"


def test_a_rollback_that_recovers_says_so(ctx):
    host = ctx.host
    before = host.paths.env.read_text()
    ctx.set("DZI_CACHE_SIZE", "12")
    plan = apply.build_plan(ctx)
    calls = {"n": 0}

    def flaky(unit, url, timeout):
        calls["n"] += 1
        return (calls["n"] > 1), "wsi-app.service did not answer within 60 s"
    host.wait_healthy = flaky
    out = apply.execute(ctx, plan, lambda *a: None)
    assert not out.ok and out.rolled_back
    assert "previous settings" in out.lines[0]
    assert host.paths.env.read_text() == before
    assert ctx.pending   # nothing was applied: the changes are still there to fix


def test_a_failed_install_reruns_install_on_the_old_file(ctx):
    host = ctx.host
    before = host.paths.env.read_text()
    seen = []
    host.on_install = lambda: seen.append(host.paths.env.read_text())
    host.install_rc = 1
    ctx.set("WSI_PUBLIC_BASE_URL", "https://wsi.example.org")
    out, _ = run(ctx)
    assert not out.ok
    assert "WSI_PUBLIC_BASE_URL=https://wsi.example.org" in seen[0]
    assert seen[1] == before
    streams = [c for c in host.calls if c[0] == "stream"]
    assert all(c[2] == "1" for c in streams)     # WSI_SKIP_TAG_CHECKOUT=1 every time


def test_nginx_rejecting_the_tile_cache_size_stops_before_wsi_env(ctx):
    host = ctx.host
    before = host.paths.env.read_text()
    host.nginx_ok = False
    ctx.set("host:tile_cache_max_size", "200g")
    ctx.set("DZI_CACHE_SIZE", "12")
    out, _ = run(ctx)
    assert not out.ok
    assert host.paths.env.read_text() == before
    assert host.restarts() == []


def test_the_access_log_preset_is_checked_and_put_back(ctx):
    host = ctx.host
    snippet = host.paths.access_log
    snippet.parent.mkdir(parents=True, exist_ok=True)
    snippet.write_text("access_log syslog:server=10.0.0.1 combined;\n")
    host.nginx_ok = False
    ctx.set("host:access_log", "off")
    out, _ = run(ctx)
    assert not out.ok
    assert snippet.read_text() == "access_log syslog:server=10.0.0.1 combined;\n"
    host.nginx_ok = True
    ctx.set("host:access_log", "off")
    out, _ = run(ctx)
    assert out.ok and "access_log off;" in snippet.read_text()
    assert ("reload", "nginx") in host.calls


def test_undo_puts_the_newest_backup_back(ctx):
    host = ctx.host
    original = host.paths.env.read_text()
    ctx.set("DZI_CACHE_SIZE", "12")
    ctx.set("WSI_SYNC_REQUIRE_NAME", "1")
    assert run(ctx)[0].ok
    plan, src = apply.undo_plan(ctx)
    assert sorted(c.key for c in plan.changes) == ["DZI_CACHE_SIZE", "WSI_SYNC_REQUIRE_NAME"]
    assert [s.id for s in plan.steps] == ["backup", "write", "restart_app", "restart_sync",
                                          "health"]
    out = apply.execute(ctx, plan, lambda *a: None)
    assert out.ok
    assert host.paths.env.read_text() == original


def test_no_backup_no_undo(ctx):
    assert apply.undo_plan(ctx) == (None, None)


def test_only_the_newest_backups_are_kept(ctx, monkeypatch):
    d = ctx.host.paths.env_backups
    d.mkdir(parents=True)
    for i in range(apply.KEEP_BACKUPS + 5):
        p = d / f"wsi.env.2026010{i:02d}"
        p.write_text(str(i))
        os.utime(p, (1_700_000_000 + i, 1_700_000_000 + i))
    apply.backup_env(ctx)
    kept = apply.list_backups(d)
    assert len(kept) == apply.KEEP_BACKUPS
    assert (d / "wsi.env.202601000").exists() is False


def test_a_symlinked_wsi_env_stays_a_link(tmp_path):
    host = FakeHost(tmp_path / "h", EXAMPLE_ENV)
    real = tmp_path / "managed.env"
    real.write_text(host.paths.env.read_text())
    host.paths.env.unlink()
    host.paths.env.symlink_to(real)
    ctx = Context.load(SCHEMA, host)
    ctx.set("DZI_CACHE_SIZE", "10")
    out, _ = run(ctx)
    assert out.ok
    assert host.paths.env.is_symlink()
    assert "DZI_CACHE_SIZE=10" in real.read_text()


def test_an_nginx_setting_that_went_through_is_kept_and_said_so(ctx):
    host = ctx.host
    host.healthy_after["wsi-app.service"] = False
    ctx.set("host:tile_cache_max_size", "200g")
    ctx.set("DZI_CACHE_SIZE", "12")
    out, _ = run(ctx)
    assert not out.ok
    assert "Kept (nginx accepted it): tile cache size." in out.lines
    assert ctx.current["host:tile_cache_max_size"] == "200g"
    assert ctx.pending_keys() == ["DZI_CACHE_SIZE"]
