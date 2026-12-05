"""tesseractl: what an operator types becomes the raw wsi.env value, and a raw
value reads back as something a person understands."""
from __future__ import annotations

import pytest

from .tesseractl_support import LIB  # noqa: F401

from tesseractl import ui  # noqa: E402
from tesseractl.schema import InputError, Schema, display, parse_input, validate_raw  # noqa: E402

S = Schema.load().settings


@pytest.mark.parametrize("key,typed,raw", [
    ("WSI_MAX_UPLOAD_BYTES", "32G", "34359738368"),
    ("WSI_MAX_UPLOAD_BYTES", "32gb", "34359738368"),
    ("WSI_MAX_UPLOAD_BYTES", "1.5 GiB", "1610612736"),
    ("WSI_MAX_UPLOAD_BYTES", "17179869184", "17179869184"),
    ("JWT_TTL_SECONDS", "12h", "43200"),
    ("JWT_TTL_SECONDS", "1h30m", "5400"),
    ("JWT_TTL_SECONDS", "90 min", "5400"),
    ("JWT_TTL_SECONDS", "3600", "3600"),
    ("WSI_LAN_PROBE_TIMEOUT_MS", "12s", "12000"),
    ("WSI_LAN_PROBE_TIMEOUT_MS", "500", "500"),
    ("ADMIN_LOGIN_MAX_FAILURES", "10", "10"),
    ("WSI_SYNC_FOLLOWERS_PER_ROOM_MAX", "1,000", "1000"),
    ("WSI_CACHE_RAM_FRACTION", "50%", "50"),
    ("WSI_UPDATE_CHECK", "off", "0"),
    ("WSI_UPDATE_CHECK", "Yes", "1"),
    ("WSI_ERROR_LOG_LEVEL", "error", "ERROR"),
    ("WSI_ALLOWED_EXTENSIONS", "svs ndpi, .TIFF", ".svs,.ndpi,.tiff"),
    ("WSI_PUBLIC_BASE_URL", "https://wsi.example.org/viewer/", "https://wsi.example.org"),
    ("WSI_PUBLIC_BASE_URL", "http://10.0.0.5:8080", "http://10.0.0.5:8080"),
    ("WSI_LAN_HOST", "LAN.wsi.Example.org", "lan.wsi.example.org"),
    ("WSI_BREAKGLASS_TRUSTED_CIDRS", "10.0.0.0/8 192.168.0.0/16", "10.0.0.0/8,192.168.0.0/16"),
    ("TRUSTED_PROXIES", "127.0.0.1, ::1", "127.0.0.1,::1"),
    ("WSI_ANALYTICS_TIMEZONE", "asia/tokyo", "Asia/Tokyo"),
    ("host:tile_cache_max_size", "200G", "200g"),
    ("host:access_log", "off", "off"),
])
def test_typed_values_become_raw_values(key, typed, raw):
    assert parse_input(S[key], typed) == raw


@pytest.mark.parametrize("key,typed,why", [
    ("WSI_MAX_UPLOAD_BYTES", "lots", "size"),
    ("JWT_TTL_SECONDS", "soon", "duration"),
    ("JWT_TTL_SECONDS", "1.5s", "whole"),
    ("ADMIN_LOGIN_MAX_FAILURES", "4.5", "whole number"),
    ("WSI_CACHE_RAM_FRACTION", "150", "largest"),
    ("WSI_UPDATE_CHECK", "maybe", "on or off"),
    ("WSI_ERROR_LOG_LEVEL", "LOUD", "Choose"),
    ("WSI_ALLOWED_EXTENSIONS", ".mrxs", "multi-file"),
    ("WSI_ALLOWED_EXTENSIONS", ".docx", "Not a supported"),
    ("WSI_PUBLIC_BASE_URL", "wsi.example.org", "URL"),
    ("WSI_LAN_HOST", "https://lan.example.org", "Hostname only"),
    ("WSI_BREAKGLASS_TRUSTED_CIDRS", "10.0.0.0/33", "not an address"),
    ("TRUSTED_PROXIES", "10.0.0.0/8", "ranges"),
    ("WSI_ANALYTICS_TIMEZONE", "Tokyo", "Asia/Tokyo"),
    ("WSI_MFA_ISSUER", "Lab #1", "#"),
    ("LDAP_CA_CERTS_FILE", "relative/ca.pem", "absolute"),
    ("host:tile_cache_max_size", "0", "size"),
])
def test_unusable_input_says_why(key, typed, why):
    with pytest.raises(InputError, match=why):
        parse_input(S[key], typed)


def test_a_path_inside_the_data_folder_is_required_where_the_app_requires_it(tmp_path):
    st = S["BACKUP_DIR"]
    if st.within_data_dir:
        with pytest.raises(InputError, match="data folder"):
            parse_input(st, "/srv/elsewhere", data_dir=str(tmp_path))
        assert parse_input(st, f"{tmp_path}/backups", data_dir=str(tmp_path)) == \
            f"{tmp_path}/backups"


def test_a_file_that_must_exist_is_checked(tmp_path):
    st = S["LDAP_CA_CERTS_FILE"]
    with pytest.raises(InputError, match="does not exist"):
        parse_input(st, str(tmp_path / "missing.pem"))
    (tmp_path / "ca.pem").write_text("x")
    assert parse_input(st, str(tmp_path / "ca.pem")) == str(tmp_path / "ca.pem")


@pytest.mark.parametrize("key,raw,shown", [
    ("WSI_MAX_UPLOAD_BYTES", "8589934592", "8 GiB"),
    ("WSI_MAX_UPLOAD_BYTES", None, "8 GiB"),
    ("TOUR_ASSET_MAX_BYTES", "2621440", "2.5 MiB"),
    ("JWT_TTL_SECONDS", "86400", "24 h"),
    ("WSI_SYNC_MAX_SESSION_AGE_SEC", "5400", "90 min"),
    ("WSI_SYNC_MAX_SESSION_AGE_SEC", "10800", "3 h"),
    ("WSI_SYNC_MAX_SESSION_AGE_SEC", "0", "0 (no limit)"),
    ("WSI_KNOWN_DEVICE_TTL_SECONDS", "2592000", "30 d"),
    ("WSI_UPDATE_CHECK", "true", "on"),
    ("WSI_PASSWORD_HASH_ROUNDS", "600000", "600,000"),
    ("UVICORN_WORKERS", None, "Auto"),
    ("WSI_PUBLIC_BASE_URL", None, "not set"),
])
def test_raw_values_read_well(key, raw, shown):
    assert display(S[key], raw) == shown


def test_secrets_are_never_shown():
    text = display(S["JWT_SECRET"], "0123456789abcdef" * 6)
    assert "0123456789" not in text and "96" in text


@pytest.mark.parametrize("key,raw,ok", [
    ("WSI_MAX_UPLOAD_BYTES", "8G", False),
    ("WSI_MAX_UPLOAD_BYTES", "8589934592", True),
    ("JWT_TTL_SECONDS", "12h", False),
    ("WSI_UPDATE_CHECK", "enabled", False),
    ("WSI_UPDATE_CHECK", "TRUE", True),
    ("WSI_ERROR_LOG_LEVEL", "warning", True),
    ("WSI_PUBLIC_BASE_URL", "wsi.example.org", False),
])
def test_values_already_in_the_file_are_checked_leniently(key, raw, ok):
    assert (validate_raw(S[key], raw) is None) == ok


@pytest.mark.parametrize("seconds,text", [
    (45, "45 s"), (90, "1 min 30 s"), (600, "10 min"), (5400, "90 min"),
    (3600 * 3, "3 h"), (3600 * 3 + 1800, "3 h 30 min"), (86400, "24 h"),
    (86400 * 7, "7 d"), (0.5, "0.5 s"),
])
def test_durations(seconds, text):
    assert ui.fmt_seconds(seconds) == text


@pytest.mark.parametrize("n,text", [
    (0, "0 B"), (1023, "1023 B"), (1024, "1 KiB"), (2621440, "2.5 MiB"),
    (8 * 1024**3, "8 GiB"), (2 * 1024**4, "2 TiB"),
])
def test_sizes(n, text):
    assert ui.fmt_bytes(n) == text
