"""tesseractl's screens, driven by scripted answers against a fake machine.

Every screen must fit 80 columns and use ASCII only (box-drawing and
ambiguous-width characters break the layout in East Asian locales), and
colour must never carry information: with colour off the text is identical.
"""
from __future__ import annotations

import importlib

import pytest

from .tesseractl_support import EXAMPLE_ENV, FakeHost, make_term

from tesseractl import ui  # noqa: E402

main_mod = importlib.import_module("tesseractl.__main__")


def drive(tmp_path, argv, *answers, env=EXAMPLE_ENV, color=False, setup=None):
    root = tmp_path / ("c" if color else "p")
    host = FakeHost(root, env)
    if setup:
        setup(host)
    term, out, script = make_term(*answers, color=color)
    rc = main_mod.main(argv, host=host, term=term)
    # the temporary folder's name is the only thing that differs between runs
    out[:] = [line.replace(str(root), "/ROOT") for line in out]
    return rc, out, host, script


def check_layout(lines):
    for line in lines:
        text = ui.plain(line)
        assert len(text) <= ui.WIDTH, f"{len(text)} columns: {text!r}"
        assert all(32 <= ord(c) < 127 for c in text), f"not ASCII: {text!r}"


# Walk through most screens: status, every view of the list, every group's
# screen and help, the editors, review, maintenance and the tools screen.
TOUR = (["1", "r", "b", "2", "d", "x", "a"]
        + [a for n in range(1, 36) for a in (str(n), "x", "?", "", "b")]
        + ["/", "upload", "b", "s", "b", "4", "1", "", "5", "", "6", "", "b", "5", "n", "q"])


@pytest.mark.parametrize("env_extra", ["", "WSI_BREAKGLASS_NOAUTH=1\nDATA_DIR=/srv/x\n"
                                           "CF_ACCESS_AUD=abc\nWSI_MAX_UPLOAD_BYTES=8G\n"])
def test_every_screen_fits_and_is_ascii(tmp_path, env_extra):
    rc, out, _, script = drive(tmp_path, [], *TOUR, env=EXAMPLE_ENV + env_extra)
    assert rc == 0
    assert not script.answers, "the tour ended early"
    check_layout(out)
    assert len(out) > 1500


def test_colour_changes_no_character(tmp_path):
    _, plain_out, _, _ = drive(tmp_path, [], *TOUR, color=False)
    _, color_out, _, _ = drive(tmp_path, [], *TOUR, color=True)
    assert any("\033[" in line for line in color_out)
    assert [ui.plain(line) for line in color_out] == plain_out


def test_no_color_and_dumb_terminals(monkeypatch):
    monkeypatch.setattr("sys.stdout.isatty", lambda: True)
    monkeypatch.setenv("TERM", "xterm")
    monkeypatch.delenv("NO_COLOR", raising=False)
    assert ui.Term().color
    monkeypatch.setenv("NO_COLOR", "1")
    assert not ui.Term().color
    monkeypatch.delenv("NO_COLOR")
    monkeypatch.setenv("TERM", "dumb")
    assert not ui.Term().color


def test_edit_review_and_apply(tmp_path):
    # Settings > Slide uploads > Max upload size: a bad answer, then 32G
    rc, out, host, _ = drive(tmp_path, [], "2", "4", "1", "lots", "32g", "y",
                             "s", "y", "", "b", "q")
    text = "\n".join(out)
    assert "Enter a size such as 32G" in text
    assert "Max slide upload size: 8 GiB -> 32 GiB" in text
    assert "Run install.sh" in text
    assert "Done. The change is in effect." in text
    assert "WSI_MAX_UPLOAD_BYTES=34359738368" in host.paths.env.read_text()


def test_the_workers_editor_shows_the_result(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "5", "1", "2", "6", "y", "s", "y", "",
                             "b", "q")
    text = "\n".join(out)
    assert "Result   6 workers x 4 GiB slide cache" in text
    assert "was 4 workers x 6 GiB slide cache" in text
    assert "UVICORN_WORKERS=6" in host.paths.env.read_text()
    assert host.restarts() == ["wsi-app.service"]


def test_declining_a_change_keeps_nothing(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "5", "1", "3", "50", "n", "b", "q")
    assert "Not changed." in "\n".join(out)
    assert "UVICORN_WORKERS_PERCENT" not in host.paths.env.read_text()


def test_quitting_with_unsaved_changes_asks(tmp_path):
    rc, out, host, script = drive(tmp_path, [], "2", "8", "1", "2h", "y", "b", "b", "q", "n",
                                  "q", "y")
    assert rc == 0
    assert any("Quit and discard 1 unsaved change?" in p for p in script.prompts)
    assert "10800" not in host.paths.env.read_text()


def test_regenerating_a_key_needs_its_name_typed(tmp_path):
    env = EXAMPLE_ENV
    rc, out, host, _ = drive(tmp_path, [], "2", "a", "5", "4", "jwt", "b", "b", "q",
                             env=env)
    assert "Not changed." in "\n".join(out)
    rc, out, host, _ = drive(tmp_path / "2", [], "2", "a", "5", "4", "JWT_SECRET", "s", "y",
                             "", "b", "q", env=env)
    text = "\n".join(out)
    assert "sign out every dashboard user" in text
    new = [ln for ln in host.paths.env.read_text().splitlines()
           if ln.startswith("JWT_SECRET=")][0]
    assert len(new) == len("JWT_SECRET=") + 96 and new != "JWT_SECRET=" + "a" * 96
    assert new.split("=", 1)[1] not in text
    assert host.restarts() == ["wsi-app.service", "wsi-sync.service"]


def test_turning_on_break_glass_needs_the_key_typed(tmp_path):
    # All view: Break-glass access is group 10; [e] enable
    rc, out, host, _ = drive(tmp_path, [], "2", "a", "10", "e", "yes", "b", "b", "q")
    assert "WSI_BREAKGLASS_NOAUTH" not in host.paths.env.read_text()
    rc, out, host, _ = drive(tmp_path / "2", [], "2", "a", "10", "e",
                             "WSI_BREAKGLASS_NOAUTH", "y", "s", "y", "", "b", "b", "q")
    assert "WSI_BREAKGLASS_NOAUTH=1" in host.paths.env.read_text()
    assert "!! Break-glass is ON" in "\n".join(out)


def test_cloudflare_access_wizard(tmp_path, monkeypatch):
    monkeypatch.setattr(main_mod, "cloudflare_keys", lambda team: 2)
    env = (EXAMPLE_ENV + "WSI_PUBLIC_BASE_URL=https://wsi.example.org\n"
           "WSI_LAN_HOST=lan.example.org\n")
    aud = "4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2"
    rc, out, host, _ = drive(tmp_path, [], "2", "d", "3", "e", "team.cloudflareaccess.com",
                             aud, "y", "y", "s", "y", "", "b", "b", "q", env=env)
    text = host.paths.env.read_text()
    assert "CF_ACCESS_TEAM_DOMAIN=team.cloudflareaccess.com" in text
    assert f"CF_ACCESS_AUD={aud}" in text
    assert "WSI_SESSION_COOKIE_DOMAIN=example.org" in text
    assert "signing keys found (2)" in "\n".join(out)


def test_a_preset(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "8", "p", "2", "y", "s", "y", "", "b", "b",
                             "q")
    assert "WSI_SYNC_MAX_SESSION_AGE_SEC=10800" in host.paths.env.read_text()
    assert host.restarts() == ["wsi-sync.service"]


def test_search_opens_the_setting(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "/", "JWT_TTL", "1", "12h", "y", "b", "q")
    assert "Dashboard sign-in lifetime: 24 h -> 12 h" in "\n".join(out)


def test_read_only_settings_offer_removal_of_a_stray_line(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "a", "34", "1", "r", "y", "s", "y", "",
                             "b", "b", "q", env=EXAMPLE_ENV + "WSI_PROCESS_ROLE=sync\n")
    assert "#WSI_PROCESS_ROLE=sync" in host.paths.env.read_text()


def test_undo_from_maintenance(tmp_path):
    rc, out, host, _ = drive(tmp_path, [], "2", "4", "1", "4g", "y", "s", "y", "", "b",
                             "b", "4", "7", "y", "", "b", "q")
    assert host.paths.env.read_text() == EXAMPLE_ENV
    assert "Undoing the last change" in "\n".join(out)


def test_update_screen_runs_update_sh(tmp_path, monkeypatch):
    seen = []
    monkeypatch.setattr(main_mod.update, "reexec_status", lambda ctx: seen.append("reexec"))

    def setup(host):
        host.latest = "v1.3.0"
    rc, out, host, _ = drive(tmp_path, [], "3", "u", "y", "", "q", setup=setup)
    text = "\n".join(out)
    assert "Latest      v1.3.0" in text
    assert "v1.2.3 automatically" in text
    assert "did not finish" not in text
    assert any(c[0] == "stream" and c[1][-1].endswith("update.sh") for c in host.calls)
    assert seen == ["reexec"]


def test_cli_status_check_exit_codes(tmp_path):
    rc, out, _, _ = drive(tmp_path, ["status", "--check"])
    assert rc == 0
    rc, out, _, _ = drive(tmp_path / "2", ["status", "--check"],
                          env=EXAMPLE_ENV + "WSI_API_DOCS=1\n")
    assert rc == 1
    rc, out, _, _ = drive(tmp_path / "3", ["status", "--check"],
                          setup=lambda h: h.states.update({"wsi-app.service": "failed"}))
    assert rc == 2
    check_layout(out)


def test_cli_config(tmp_path):
    rc, out, host, _ = drive(tmp_path, ["config", "get", "jwt_ttl_seconds"])
    assert out == ["JWT_TTL_SECONDS  24 h  (default)"]
    rc, out, host, _ = drive(tmp_path / "1", ["config", "set", "JWT_TTL_SECONDS", "12h",
                                             "--yes"])
    assert rc == 0 and "JWT_TTL_SECONDS=43200" in host.paths.env.read_text()
    rc, out, host, _ = drive(tmp_path / "2", ["config", "set", "JWT_TTL_SECONDS", "soon"])
    assert rc == 2 and "Enter a duration" in out[0]
    rc, out, host, _ = drive(tmp_path / "3", ["config", "set", "DATA_DIR", "/srv"])
    assert rc == 1 and "read only" in out[0]
    rc, out, host, _ = drive(tmp_path / "4", ["config", "set", "JWT_SECRET", "x"])
    assert rc == 1
    rc, out, host, _ = drive(tmp_path / "4b", ["config", "reset", "JWT_SECRET", "--yes"])
    assert rc == 1 and "JWT_SECRET=" + "a" * 96 in host.paths.env.read_text()
    rc, out, host, _ = drive(tmp_path / "5", ["config", "set", "WSI_BREAKGLASS_NOAUTH", "on"],
                             "no")
    assert rc == 1 and "NOAUTH" not in host.paths.env.read_text()
    rc, out, host, _ = drive(tmp_path / "6", ["config", "list", "--all"])
    assert any("JWT_SECRET" in ln and "aaaa" in ln and "a" * 10 not in ln for ln in out)
    check_layout(out)
    rc, out, host, _ = drive(tmp_path / "7", ["config", "set", "WSI_UPDATE_CHECK", "off"],
                             "n")
    assert rc == 1 and "WSI_UPDATE_CHECK" not in host.paths.env.read_text()
