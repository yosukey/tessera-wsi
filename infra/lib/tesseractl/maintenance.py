"""Maintenance actions: the tile cache, restarts, logs, the nginx config
test, undoing the last settings change, and the optional host tools.

Each action returns the lines to show; the menu in __main__ asks first
where an action interrupts anything.
"""
from __future__ import annotations

from . import nginx, ui
from .apply import APP_TIMEOUT, SYNC_TIMEOUT
from .host import APP_HEALTH, SYNC_HEALTH
from .rules import Context

ITEMS = [
    ("1", "Tile cache usage", "How much of the tile cache is used"),
    ("2", "Clear the tile cache", "Tiles are made again as people view slides"),
    ("3", "Restart wsi-app", "A few seconds; live sessions keep running"),
    ("4", "Restart wsi-sync", "Ends live sessions"),
    ("5", "Recent logs", "Last 60 lines from wsi-app and wsi-sync"),
    ("6", "Test the nginx config", "nginx -t"),
    ("7", "Undo the last settings change", "Put the previous wsi.env back"),
]


def tile_cache_status(ctx: Context) -> list[str]:
    return [ui.fit("   " + ln, ui.WIDTH) for ln in
            ui.plain(nginx.tile_cache_status(ctx.host)).splitlines()]


def clear_tile_cache(ctx: Context) -> list[str]:
    ok, msg = nginx.clear_tile_cache(ctx.host)
    tail = [ui.fit("   " + ln, ui.WIDTH) for ln in ui.plain(msg).splitlines()[-5:]]
    return [" Tile cache cleared." if ok else " Clearing the tile cache failed:"] + tail


def restart(ctx: Context, which: str) -> list[str]:
    unit, url, timeout = {
        "app": ("wsi-app.service", APP_HEALTH, APP_TIMEOUT),
        "sync": ("wsi-sync.service", SYNC_HEALTH, SYNC_TIMEOUT),
    }[which]
    if not ctx.host.restart(unit):
        return [f" Could not restart {unit}.",
                f" Details:  sudo journalctl -u {unit} -n 50 --no-pager"]
    ok, why = ctx.host.wait_healthy(unit, url, timeout)
    if ok:
        return [f" {unit} restarted and answering."]
    return [f" {unit} restarted, but {why}.",
            f" Details:  sudo journalctl -u {unit} -n 50 --no-pager"]


def logs(ctx: Context, lines: int = 60) -> list[str]:
    r = ctx.host.run(["journalctl", "-u", "wsi-app", "-u", "wsi-sync", "-n", str(lines),
                      "--no-pager", "-o", "short-iso"], timeout=30)
    text = r.stdout if r.returncode == 0 else (r.stderr or "journalctl failed")
    return [ui.fit(ln.expandtabs(), ui.WIDTH) for ln in ui.plain(text).splitlines()]


def nginx_test(ctx: Context) -> list[str]:
    ok, msg = ctx.host.nginx_test()
    head = " nginx config test passed." if ok else " nginx config test FAILED:"
    return [head] + [ui.fit("   " + ln, ui.WIDTH) for ln in msg.splitlines()]
