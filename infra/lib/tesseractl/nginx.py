"""The two settings kept in nginx rather than wsi.env.

Tile cache size and clearing go through infra/nginx-cache.sh (its
non-interactive options), so the keys_zone scaling, the RAM cap, the
``nginx -t`` roll-back and the persisted size that install.sh re-applies
stay in one place. The access-log snippet is written here: install.sh only
creates it when missing and never overwrites it, so a preset written by
tesseractl survives updates.
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

from .host import DEFAULT_ACCESS_LOG, OFF_ACCESS_LOG, Host

ACCESS_LOG_HEADER = ("# Written by tesseractl (Settings > Web access log).\n"
                     "# Edit it by hand for your own format or target; tesseractl then\n"
                     "# shows it as custom and leaves it alone.\n")


def set_tile_cache_size(host: Host, size: str) -> tuple[bool, str]:
    r = host.run([*host.script("nginx-cache.sh"), "--set-max-size", size], timeout=120)
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def clear_tile_cache(host: Host) -> tuple[bool, str]:
    r = host.run([*host.script("nginx-cache.sh"), "--clear", "--yes"], timeout=1800)
    return r.returncode == 0, (r.stdout + r.stderr).strip()


def tile_cache_status(host: Host) -> str:
    r = host.run([*host.script("nginx-cache.sh"), "--status"], timeout=300)
    return (r.stdout + r.stderr).strip()


def set_access_log(host: Host, mode: str) -> tuple[bool, str]:
    """Write the preset, check it with nginx -t, reload; put the previous
    file back when nginx rejects it."""
    path: Path = host.paths.access_log
    body = {"default": DEFAULT_ACCESS_LOG, "off": OFF_ACCESS_LOG}[mode]
    try:
        old = path.read_bytes()
    except FileNotFoundError:
        old = None
    if path.is_symlink():
        return False, f"{path} is a symlink; edit the file it points to by hand"
    path.parent.mkdir(parents=True, exist_ok=True)
    _write(path, (ACCESS_LOG_HEADER + body).encode())
    ok, msg = host.nginx_test()
    if not ok:
        if old is None:
            path.unlink(missing_ok=True)
        else:
            _write(path, old)
        return False, "nginx -t rejected it; the previous file was put back\n" + msg
    if host.is_active("nginx") and not host.reload("nginx"):
        return False, "nginx reload failed"
    return True, f"access log: {mode}"


def _write(path: Path, data: bytes) -> None:
    fd, tmp = tempfile.mkstemp(prefix=".wsi-access-log.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
