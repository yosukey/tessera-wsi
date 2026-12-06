#!/usr/bin/env bash
# =====================================================================
# tesseractl - set up and control a Tessera server from the terminal
#
# Usage (install.sh puts a /usr/local/bin/tesseractl that runs this file):
#   sudo tesseractl                 menu: status, settings, update, maintenance
#   sudo tesseractl status [--check]
#   sudo tesseractl config list|get|set|reset|undo|open ...
#   sudo tesseractl update
#   sudo tesseractl --help
# or, from the clone:
#   cd ~/wsi && sudo bash infra/tesseractl.sh
#
# Settings changes are collected first and applied together from
# "Review & apply": /etc/wsi/wsi.env is backed up to /etc/wsi/backups, written
# in one atomic replace, and only the services the changes need are
# restarted and health-checked; a failed step puts the previous file back.
# See docs/tesseractl.md.
#
# Environment:
#   NO_COLOR=1      no colour (also --plain, and whenever output is not a
#                   terminal)
#   WSI_ENV=<path>  another wsi.env (tests)
# =====================================================================
set -euo pipefail

# Root runs code from this script's own tree: the Python package in
# lib/tesseractl, lib/envfile_set.py, systemd/wsi-calc.sh, and the scripts it
# hands work to (install.sh, update.sh, nginx-cache.sh, install-ops-tools.sh).
# So, like those, it runs from the operator's clone and refuses a tree that an
# account other than root or the operator could have rewritten -- above all
# the deployed copy under /opt/wsi, which belongs to the service user.
# Symlinks are resolved first (the /usr/local/bin shim, a link into /opt/wsi),
# and nothing is read from the tree before the check passes.
SELF="$(realpath -- "${BASH_SOURCE[0]}")"
SELF_DIR="$(dirname -- "$SELF")"
untrusted_tree() {
    printf '\033[31mError: refusing to run %s: %s.\033[0m\n' "$SELF" "$1" >&2
    printf 'It runs code from %s as root, so only root or you may be able\n' "$SELF_DIR" >&2
    printf 'to change that tree. Run it from your clone instead:\n' >&2
    printf '  cd ~/wsi && sudo bash infra/%s\n' "${SELF##*/}" >&2
    exit 1
}

for _home in /opt/wsi ${APP_HOME:+"$APP_HOME"}; do
    _home="$(realpath -m -- "$_home")"
    case "$SELF_DIR/" in
        "$_home"/*) untrusted_tree "it is inside $_home, the service user's deployed copy" ;;
    esac
done
# The operator: whoever ran sudo, else (a root shell from `sudo su -`, which
# drops SUDO_UID) the account the login session belongs to -- as in update.sh.
_op="${SUDO_UID:-}"
if [[ -z "$_op" ]]; then _op="$(id -u -- "$(logname 2>/dev/null)" 2>/dev/null || true)"; fi
_pkg="$SELF_DIR/lib/tesseractl"
_paths=("$SELF_DIR" "$SELF" "$SELF_DIR/lib" "$SELF_DIR/lib/envfile_set.py"
        "$SELF_DIR/systemd" "$SELF_DIR/systemd/wsi-calc.sh"
        "$SELF_DIR/install.sh" "$SELF_DIR/update.sh" "$SELF_DIR/nginx-cache.sh"
        "$SELF_DIR/install-ops-tools.sh" "$_pkg" "$_pkg/__main__.py" "$_pkg/schema.json")
# Every module of the package, plus anything else that sits in its folder
# (python3 would import a planted module from there).
while IFS= read -r -d '' _f; do
    _paths+=("$_f")
done < <(find "$_pkg" -mindepth 1 -maxdepth 2 -print0 2>/dev/null)
for _p in "${_paths[@]}"; do
    read -r _uid _user _mode < <(stat -L -c '%u %U %a' -- "$_p" 2>/dev/null) \
        || untrusted_tree "$_p is missing"
    if [[ "$_uid" != 0 && "$_uid" != "$EUID" && "$_uid" != "$_op" ]]; then
        untrusted_tree "$_p is owned by $_user, neither root nor you"
    fi
    if (( 8#$_mode & 8#002 )); then
        untrusted_tree "$_p is writable by every user"
    fi
done
unset _home _op _p _uid _user _mode _pkg _paths _f

# After the check, so a refused tree is reported before any sudo prompt.
if [[ $EUID -ne 0 ]]; then
    # Settings, services and /etc/wsi/wsi.env (0600) all need root. Asking
    # sudo here saves a non-technical operator the retry.
    if command -v sudo >/dev/null 2>&1 && [[ -t 0 ]]; then
        exec sudo -- /bin/bash "$SELF" "$@"
    fi
    printf 'tesseractl needs root. Run: sudo tesseractl\n' >&2
    exit 1
fi

PY_FLOOR="3.10"
if ! PY_HAVE="$(python3 -I -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null)"; then
    printf 'tesseractl needs python3, which does not run here.\n' >&2
    exit 1
fi
if [[ "$(printf '%s\n%s\n' "$PY_FLOOR" "$PY_HAVE" | sort -V | head -n1)" != "$PY_FLOOR" ]]; then
    printf 'tesseractl needs Python %s or newer; this host has %s.\n' "$PY_FLOOR" "$PY_HAVE" >&2
    exit 1
fi

# -I: no user site-packages, no PYTHON* variables, and not the current
# directory on sys.path (the package adds its own folder); -B: no .pyc
# files written into the operator's clone as root.
exec python3 -I -B "$SELF_DIR/lib/tesseractl/__main__.py" "$@"
