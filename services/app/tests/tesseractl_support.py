"""Shared by the test_tesseractl_*.py files: puts infra/lib on sys.path (as
tesseractl's own __main__ does) and provides a fake machine.

``FakeHost`` keeps every file tesseractl touches under a temporary folder
and answers the systemd / nginx / git questions from plain attributes, so
the screens and the apply flow run here without root, systemd or nginx.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from typing import Callable, Optional

LIB = Path(__file__).resolve().parents[3] / "infra" / "lib"
if str(LIB) not in sys.path:
    sys.path.insert(0, str(LIB))

from tesseractl import ui  # noqa: E402
from tesseractl.host import Host, Paths  # noqa: E402

EXAMPLE_ENV = (
    "# test wsi.env\n"
    "JWT_SECRET=" + "a" * 96 + "\n"
    "WSI_MFA_KEY=" + "b" * 64 + "\n"
    "ANALYTICS_HASH_SALT=" + "c" * 64 + "\n"
    "ADMIN_BOOTSTRAP_PASSWORD=" + "d" * 24 + "\n"
    "DATABASE_URL=sqlite:////var/lib/wsi/wsi.db\n"
    "DATA_DIR=/var/lib/wsi\n"
)


class FakeHost(Host):
    def __init__(self, root: Path, env_text: str = EXAMPLE_ENV) -> None:
        repo = root / "repo"
        (repo / "infra").mkdir(parents=True)
        paths = Paths(
            repo=repo,
            env=root / "etc" / "wsi.env",
            env_backups=root / "etc" / "backups",
            tile_cache_size=root / "etc" / "nginx-cache-max-size",
            nginx_site=root / "nginx" / "wsi",
            access_log=root / "nginx" / "wsi-access-log.conf",
            cache_stat=root / "run" / "cache_stat.json",
            app_home=root / "opt",
        )
        paths.env.parent.mkdir(parents=True)
        paths.env.write_text(env_text)
        paths.env.chmod(0o600)
        super().__init__(paths, operator=None)
        self.calls: list[tuple] = []
        self.states = {"wsi-app.service": "active", "wsi-sync.service": "active",
                       "nginx.service": "active"}
        self.restart_ok = True
        self.healthy_after: dict[str, bool] = {}       # unit -> healthy?
        self.install_rc = 0
        self.update_rc = 0
        self.nginx_ok = True
        self.connections: Optional[int] = 0
        self.version = "v1.2.3"
        self.latest: Optional[str] = "v1.2.3"
        self.workers = 4
        self.cache_bytes = 6 * 1024**3
        self.on_install: Optional[Callable[[], None]] = None

    # commands
    def run(self, argv, timeout=60, env=None, input=None):
        self.calls.append(("run", tuple(argv)))
        if argv[:2] == ["/bin/bash", str(self.paths.infra / "nginx-cache.sh")]:
            if "--set-max-size" in argv:
                if not self.nginx_ok:
                    return subprocess.CompletedProcess(argv, 1, "", "nginx -t failed")
                self.paths.tile_cache_size.write_text(argv[-1] + "\n")
                return subprocess.CompletedProcess(argv, 0, "max_size set\n", "")
            if "--status" in argv:
                return subprocess.CompletedProcess(argv, 0, "used 1 GiB of 200g\n", "")
            return subprocess.CompletedProcess(argv, 0, "cleared\n", "")
        if argv and argv[0] == "journalctl":
            return subprocess.CompletedProcess(argv, 0, "log line 1\nlog line 2\n", "")
        return subprocess.CompletedProcess(argv, 0, "", "")

    def stream(self, argv, env=None):
        self.calls.append(("stream", tuple(argv), (env or {}).get("WSI_SKIP_TAG_CHECKOUT")))
        name = Path(argv[-1]).name
        if name == "install.sh":
            if self.on_install:
                self.on_install()
            return self.install_rc
        if name == "update.sh":
            return self.update_rc
        return 0

    # services
    def service(self, name):
        from tesseractl.host import Service
        return Service(name, self.states.get(name, "active"), "10:00")

    def restart(self, name):
        self.calls.append(("restart", name))
        return self.restart_ok

    def reload(self, name):
        self.calls.append(("reload", name))
        return True

    def is_active(self, name):
        return self.states.get(name if name.endswith(".service") else name + ".service") == "active"

    def is_failed(self, name):
        return False

    def wait_healthy(self, unit, url, timeout):
        self.calls.append(("health", unit))
        if self.healthy_after.get(unit, True):
            return True, "ok"
        return False, f"{unit} did not answer within {int(timeout)} s"

    def nginx_test(self):
        self.calls.append(("nginx -t",))
        return self.nginx_ok, "" if self.nginx_ok else "nginx: [emerg] bad config"

    def sync_connections(self):
        return self.connections

    # machine
    def cpu_cores(self):
        return 8

    def mem_total(self):
        return 32 * 1024**3

    def sizing(self, env, workers, percent, cache_bytes):
        w = int(workers) if workers else self.workers
        if percent:
            w = max(1, 8 * int(percent) // 100)
        c = int(cache_bytes) if cache_bytes else self.cache_bytes * self.workers // w
        return w, c

    def disk(self, path):
        return 400 * 1024**3, 1800 * 1024**3

    def tile_cache_used(self):
        return 1024**3

    def os_timezone(self):
        return "Asia/Tokyo"

    def latest_backup_age(self, backup_dir):
        return 3600.0

    # versions
    def git(self, *args, timeout=20):
        self.calls.append(("git", args))
        return subprocess.CompletedProcess(args, 0, "", "")

    def deployed_version(self):
        return self.version

    def latest_release(self, timeout=8):
        return self.latest

    def clone_clean(self):
        return True

    def restarts(self) -> list[str]:
        return [c[1] for c in self.calls if c[0] == "restart"]


class Script:
    """Answers for Term.ask, in order; EOF once they run out."""

    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.prompts: list[str] = []

    def __call__(self, prompt: str) -> str:
        self.prompts.append(prompt)
        if not self.answers:
            raise EOFError
        return self.answers.pop(0)


def make_term(*answers: str, color: bool = False) -> tuple[ui.Term, list[str], Script]:
    out: list[str] = []
    script = Script(*answers)
    return ui.Term(color=color, out=out.append, reader=script), out, script
