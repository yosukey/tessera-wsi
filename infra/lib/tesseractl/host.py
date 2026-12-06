"""Everything tesseractl asks of the machine: service state, health checks,
restarts, git, disk, and the files outside wsi.env it manages.

One object (``Host``) so the tests can replace the machine with a fake and
drive the screens and the apply flow without systemd, nginx or root.
"""
from __future__ import annotations

import json
import os
import pwd
import re
import shutil
import subprocess
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, Sequence

APP_HEALTH = "http://127.0.0.1:8000/api/health"
SYNC_HEALTH = "http://127.0.0.1:8001/api/health"
DEFAULT_ACCESS_LOG = "access_log /var/log/nginx/access.log wsi_combined;\n"
OFF_ACCESS_LOG = "access_log off;\n"
_RELEASE_RE = re.compile(r"^v([0-9]+)\.([0-9]+)\.([0-9]+)$")


@dataclass
class Paths:
    repo: Path                                   # the operator's clone
    env: Path = Path("/etc/wsi/wsi.env")
    env_backups: Path = Path("/etc/wsi/backups")
    tile_cache_size: Path = Path("/etc/wsi/nginx-cache-max-size")
    nginx_site: Path = Path("/etc/nginx/sites-available/wsi")
    access_log: Path = Path("/etc/nginx/snippets/wsi-access-log.conf")
    cache_stat: Path = Path("/run/wsi-cache-stat/nginx_cache_stat.json")
    app_home: Path = Path("/opt/wsi")

    @property
    def infra(self) -> Path:
        return self.repo / "infra"

    @classmethod
    def from_environment(cls, repo: Path) -> "Paths":
        """The standard locations; WSI_ENV etc. move them (as in the other
        infra scripts), for tests and unusual hosts."""
        e = os.environ
        return cls(
            repo=repo,
            env=Path(e.get("WSI_ENV", "/etc/wsi/wsi.env")),
            env_backups=Path(e.get("TESSERACTL_ENV_BACKUPS", "/etc/wsi/backups")),
            tile_cache_size=Path(e.get("WSI_NGINX_CACHE_SIZE_FILE",
                                       "/etc/wsi/nginx-cache-max-size")),
            nginx_site=Path(e.get("WSI_NGINX_CONF", "/etc/nginx/sites-available/wsi")),
            access_log=Path(e.get("WSI_ACCESS_LOG_SNIPPET",
                                  "/etc/nginx/snippets/wsi-access-log.conf")),
        )


@dataclass
class Service:
    name: str
    state: str          # active | inactive | failed | activating | unknown
    since: str = ""


@dataclass
class Host:
    paths: Paths
    operator: Optional[str] = field(default_factory=lambda: os.environ.get("SUDO_USER"))

    # --- commands ---------------------------------------------------------
    def run(self, argv: Sequence[str], timeout: float = 60, env: dict | None = None,
            input: str | None = None) -> subprocess.CompletedProcess:
        try:
            return subprocess.run(list(argv), capture_output=True, text=True,
                                  timeout=timeout, env=env, input=input)
        except FileNotFoundError:
            return subprocess.CompletedProcess(argv, 127, "", f"{argv[0]}: not found")
        except subprocess.TimeoutExpired:
            return subprocess.CompletedProcess(argv, 124, "", f"{argv[0]}: timed out")

    def stream(self, argv: Sequence[str], env: dict | None = None) -> int:
        """Run with the terminal attached (install.sh, update.sh)."""
        try:
            return subprocess.call(list(argv), env=env)
        except FileNotFoundError:
            return 127

    def script(self, name: str) -> list[str]:
        """argv for one of the clone's own infra scripts."""
        return ["/bin/bash", str(self.paths.infra / name)]

    # --- services -----------------------------------------------------------
    def service(self, name: str) -> Service:
        r = self.run(["systemctl", "show", name, "--property=ActiveState",
                      "--property=ActiveEnterTimestamp", "--value"], timeout=10)
        if r.returncode != 0:
            return Service(name, "unknown")
        lines = (r.stdout.splitlines() + ["", ""])[:2]
        state = lines[0].strip() or "unknown"
        since = ""
        m = re.search(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})", lines[1])
        if m and state == "active":
            since = m.group(2) if m.group(1) == time.strftime("%Y-%m-%d") else m.group(1)
        return Service(name, state, since)

    def restart(self, name: str) -> bool:
        return self.run(["systemctl", "restart", name], timeout=120).returncode == 0

    def reload(self, name: str) -> bool:
        return self.run(["systemctl", "reload", name], timeout=60).returncode == 0

    def is_active(self, name: str) -> bool:
        return self.run(["systemctl", "is-active", "--quiet", name], timeout=10).returncode == 0

    def is_failed(self, name: str) -> bool:
        return self.run(["systemctl", "is-failed", "--quiet", name], timeout=10).returncode == 0

    def healthy(self, url: str) -> bool:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:  # noqa: S310 (loopback)
                return resp.status == 200
        except Exception:
            return False

    def wait_healthy(self, unit: str, url: str, timeout: float) -> tuple[bool, str]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.is_failed(unit):
                return False, f"{unit} failed to start"
            if self.healthy(url):
                return True, "ok"
            time.sleep(1)
        return False, f"{unit} did not answer within {int(timeout)} s"

    def nginx_test(self) -> tuple[bool, str]:
        r = self.run(["nginx", "-t"], timeout=30)
        return r.returncode == 0, (r.stderr or r.stdout).strip()

    def sync_connections(self) -> Optional[int]:
        """Open connections to the live-sync service (viewers, presenters and
        index pages listening for sessions), or None when unknown."""
        r = self.run(["ss", "-Htn", "state", "established", "( sport = :8001 )"], timeout=5)
        if r.returncode != 0:
            return None
        return len([ln for ln in r.stdout.splitlines() if ln.strip()])

    # --- machine ------------------------------------------------------------
    def cpu_cores(self) -> int:
        try:
            return len(os.sched_getaffinity(0))
        except AttributeError:  # pragma: no cover - non-Linux
            return os.cpu_count() or 1

    def mem_total(self) -> Optional[int]:
        """RAM as start-wsi-app.sh sees it (cgroup limit included)."""
        r = self.run(["/bin/bash", "-c", '. "$1"; wsi_mem_total_bytes', "_",
                      str(self.paths.infra / "systemd" / "wsi-calc.sh")], timeout=10)
        return int(r.stdout) if r.returncode == 0 and r.stdout.strip().isdigit() else None

    def sizing(self, env: dict[str, str], workers: str, percent: str,
               cache_bytes: str) -> tuple[Optional[int], Optional[int]]:
        """(workers, per-worker slide cache bytes) as start-wsi-app.sh would
        compute them, by running the same wsi-calc.sh functions. ``env`` holds
        the WSI_CACHE_* values in force."""
        code = ('. "$1"; w=$(wsi_compute_workers "$2" "$3" "$4" "$5" 2>/dev/null); '
                'c=""; if [[ -n "$6" ]]; then c="$6"; else '
                'c=$(wsi_compute_cache_max_bytes "$5" "$w"); fi; echo "$w ${c}"')
        clean = {k: v for k, v in os.environ.items() if not k.startswith("WSI_CACHE_")}
        clean.update(env)
        mem = self.mem_total()
        r = self.run(["/bin/bash", "-c", code, "_",
                      str(self.paths.infra / "systemd" / "wsi-calc.sh"),
                      workers, percent, str(self.cpu_cores()), str(mem or ""), cache_bytes],
                     timeout=10, env=clean)
        parts = (r.stdout.split() + ["", ""])[:2]
        w = int(parts[0]) if parts[0].isdigit() else None
        c = int(parts[1]) if parts[1].isdigit() else None
        return w, c

    def disk(self, path: str) -> Optional[tuple[int, int]]:
        """(free, total) bytes of the filesystem holding ``path``."""
        try:
            u = shutil.disk_usage(path)
        except OSError:
            return None
        return u.free, u.total

    def tile_cache_used(self) -> Optional[int]:
        try:
            data = json.loads(self.paths.cache_stat.read_text())
            return int(data["used_bytes"])
        except Exception:
            return None

    def os_timezone(self) -> str:
        try:
            link = os.readlink("/etc/localtime")
            m = re.search(r"zoneinfo/(.+)$", link)
            if m:
                return m.group(1)
        except OSError:
            pass
        return time.tzname[0]

    def latest_backup_age(self, backup_dir: str) -> Optional[float]:
        """Seconds since the newest dashboard backup archive, or None."""
        try:
            newest = max((e.stat().st_mtime for e in os.scandir(backup_dir)
                          if e.is_file() and (e.name.endswith(".tar.zst")
                                              or e.name.endswith(".tar.gz"))),
                         default=None)
        except OSError:
            return None
        return None if newest is None else time.time() - newest

    # --- versions -------------------------------------------------------------
    def git(self, *args: str, timeout: float = 20) -> subprocess.CompletedProcess:
        """git in the clone as the operator who ran sudo (as update.sh does):
        their credentials resolve, and root never runs git hooks or config
        from a tree it does not own."""
        base = ["git", "-c", "safe.directory=*", "-C", str(self.paths.repo), *args]
        user = self.operator
        if user and user != "root" and os.geteuid() == 0:
            try:
                home = pwd.getpwnam(user).pw_dir
            except KeyError:
                home = f"/home/{user}"
            base = ["sudo", "-u", user, f"HOME={home}",
                    f"XDG_CONFIG_HOME={home}/.config", *base]
        return self.run(base, timeout=timeout)

    def deployed_version(self) -> Optional[str]:
        """The release in /opt/wsi, read as the service user (the file is
        theirs, so root must not follow a link they could plant)."""
        path = str(self.paths.app_home / "VERSION")
        argv = ["head", "-c", "256", "--", path]
        if os.geteuid() == 0:
            argv = ["sudo", "-u", "wsi", *argv]
        r = self.run(argv, timeout=10)
        v = r.stdout.strip() if r.returncode == 0 else ""
        if not v:
            g = self.git("describe", "--tags", "--always")
            v = g.stdout.strip() if g.returncode == 0 else ""
        if v and not v.startswith("v") and v[0].isdigit():
            v = "v" + v
        return v or None

    def latest_release(self, timeout: float = 8) -> Optional[str]:
        """Highest final vX.Y.Z tag on origin (pre-releases ignored, as
        update.sh does), or None when origin cannot be reached."""
        r = self.git("ls-remote", "--tags", "--refs", "origin", timeout=timeout)
        if r.returncode != 0:
            return None
        best = None
        for line in r.stdout.splitlines():
            tag = line.rsplit("refs/tags/", 1)[-1].strip()
            m = _RELEASE_RE.match(tag)
            if m:
                ver = tuple(int(x) for x in m.groups())
                if best is None or ver > best[0]:
                    best = (ver, tag)
        return best[1] if best else None

    def clone_clean(self) -> Optional[bool]:
        r = self.git("status", "--porcelain", "--untracked-files=no")
        if r.returncode != 0:
            return None
        return r.stdout.strip() == ""


def version_tuple(v: Optional[str]) -> Optional[tuple[int, int, int]]:
    if not v:
        return None
    m = re.match(r"^v?([0-9]+)\.([0-9]+)\.([0-9]+)", v)
    return tuple(int(x) for x in m.groups()) if m else None
