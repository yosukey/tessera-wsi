"""tesseractl reads /etc/wsi/wsi.env as systemd's EnvironmentFile= does, and
points at what a hand edit got wrong."""
from __future__ import annotations

from .tesseractl_support import LIB  # noqa: F401

from tesseractl.envfile import EnvFile  # noqa: E402
from tesseractl.schema import Schema  # noqa: E402

SCHEMA = Schema.load()


def parse(text: str) -> EnvFile:
    return EnvFile.parse("/etc/wsi/wsi.env", text)


def test_systemd_semantics():
    ef = parse("# comment\n"
               "; also a comment\n"
               "  JWT_TTL_SECONDS = 3600\n"
               "WSI_MFA_ISSUER=\"Lab viewer\"\n"
               "DZI_CACHE_SIZE=4\n"
               "DZI_CACHE_SIZE=6\n"
               "WSI_API_DOCS=\n")
    assert ef.values() == {"JWT_TTL_SECONDS": "3600", "WSI_MFA_ISSUER": "Lab viewer",
                           "DZI_CACHE_SIZE": "6", "WSI_API_DOCS": ""}


def test_a_missing_file_is_one_issue(tmp_path):
    ef = EnvFile.load(str(tmp_path / "nope"))
    assert not ef.exists
    assert [i.message for i in ef.issues(SCHEMA)] == [f"{tmp_path / 'nope'} does not exist"]


def test_hand_edit_mistakes_are_found():
    ef = parse("DZI_CACHE_SIZE=4\r\n"
               "DZI_CACHE_SIZE=6\r\n"
               "WSI_MAX_UPLOAD_BYTES=8G\r\n"
               "UVICORN_WORKERS=4 # four\r\n"
               "WSI_MAX_UPLOD_BYTES=1\r\n"
               "this is not an assignment\r\n")
    msgs = [(i.key, i.message) for i in ef.issues(SCHEMA)]
    text = "\n".join(f"{k} {m}" for k, m in msgs)
    assert "CRLF" in text
    assert "DZI_CACHE_SIZE set 2 times (lines 1, 2)" in text
    assert "WSI_MAX_UPLOAD_BYTES '8G' is not a plain whole number" in text
    assert "UVICORN_WORKERS a note after the value" in text
    assert "WSI_MAX_UPLOD_BYTES not a Tessera setting" in text
    assert "None not a KEY=value line" in text


def test_only_the_assignment_in_force_is_validated():
    ef = parse("WSI_MAX_UPLOAD_BYTES=8G\nWSI_MAX_UPLOAD_BYTES=8589934592\n")
    assert not [i for i in ef.issues(SCHEMA) if "whole number" in i.message]


def test_a_clean_file_has_no_issues():
    ef = parse("# generated\nJWT_SECRET=" + "a" * 96 + "\nWSI_UPDATE_CHECK=1\n")
    assert ef.issues(SCHEMA) == []
