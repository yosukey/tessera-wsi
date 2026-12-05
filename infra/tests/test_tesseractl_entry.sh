#!/usr/bin/env bash
# infra/tesseractl.sh runs the Python package in lib/tesseractl as root, so
# like install.sh and set-workers.sh it must refuse a tree that the service
# user (or anyone but root and the operator) could have rewritten -- the
# deployed copy under /opt/wsi above all, a world-writable module, or a file
# planted in the package folder -- before it runs any of it. It must then
# run from a good tree, through the /usr/local/bin/tesseractl launcher that
# install.sh writes (wsi_install_tesseractl_shim) as well.
#
# Run: bash infra/tests/test_tesseractl_entry.sh   (the ownership and
# not-root cases need root; CI runs this file under sudo)
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../.." && pwd)"
fails=0
expect() {  # expect LABEL EXPECTED ACTUAL
    if [[ "$2" == "$3" ]]; then printf 'ok   - %s\n' "$1"
    else printf 'FAIL - %s: expected %q, got %q\n' "$1" "$2" "$3"; fails=$(( fails + 1 )); fi
}

TMP="$(mktemp -d)"
chmod 755 "$TMP"
trap 'rm -rf "$TMP"' EXIT

# A scratch checkout with what tesseractl.sh checks and runs.
make_tree() {  # make_tree DIR
    mkdir -p "$1/infra/lib/tesseractl" "$1/infra/systemd"
    cp "$REPO/infra/tesseractl.sh" "$REPO/infra/install.sh" "$REPO/infra/update.sh" \
       "$REPO/infra/nginx-cache.sh" "$REPO/infra/install-ops-tools.sh" "$1/infra/"
    cp "$REPO/infra/lib/envfile_set.py" "$REPO/infra/lib/wsi-common.sh" "$1/infra/lib/"
    cp "$REPO/infra/lib/tesseractl/"*.py "$REPO/infra/lib/tesseractl/schema.json" \
       "$1/infra/lib/tesseractl/"
    cp "$REPO/infra/systemd/wsi-calc.sh" "$1/infra/systemd/"
    chmod 755 "$1" "$1/infra" "$1/infra/lib" "$1/infra/lib/tesseractl" "$1/infra/systemd"
    chmod 644 "$1/infra/lib/tesseractl/"*
}

run() {  # run SCRIPT [ENV=VAL ...] -- [ARGS...]: combined output
    local script="$1"; shift
    local envs=()
    while [[ $# -gt 0 && "$1" != "--" ]]; do envs+=("$1"); shift; done
    [[ "${1:-}" == "--" ]] && shift
    ( cd / && env "${envs[@]}" bash "$script" "$@" 2>&1 </dev/null ) | head -40
}

ENV_FILE="$TMP/wsi.env"
printf 'JWT_SECRET=%s\nJWT_TTL_SECONDS=43200\n' "$(printf 'a%.0s' {1..96})" > "$ENV_FILE"

# 1. Inside the deployed copy (and through a symlink to it): refused.
make_tree "$TMP/opt-wsi"
out="$(run "$TMP/opt-wsi/infra/tesseractl.sh" APP_HOME="$TMP/opt-wsi")"
expect "refuses to run from inside APP_HOME" "yes" \
    "$(grep -q "refusing to run.*it is inside $TMP/opt-wsi, the service user's deployed copy" <<<"$out" && echo yes)"
expect "...and tells the operator to use their clone" "yes" \
    "$(grep -q "cd ~/wsi && sudo bash infra/tesseractl.sh" <<<"$out" && echo yes)"
ln -sfn "$TMP/opt-wsi" "$TMP/link-to-opt"
out="$(run "$TMP/link-to-opt/infra/tesseractl.sh" APP_HOME="$TMP/opt-wsi")"
expect "a symlink into APP_HOME is caught too" "yes" \
    "$(grep -q "refusing to run" <<<"$out" && echo yes)"

# 2. A world-writable module, or a world-writable file planted next to them.
make_tree "$TMP/clone-ww"
chmod 666 "$TMP/clone-ww/infra/lib/tesseractl/apply.py"
out="$(run "$TMP/clone-ww/infra/tesseractl.sh" APP_HOME="$TMP/not-this")"
expect "a world-writable module is refused" "yes" \
    "$(grep -q "apply.py is writable by every user" <<<"$out" && echo yes)"
make_tree "$TMP/clone-plant"
printf 'raise SystemExit("planted")\n' > "$TMP/clone-plant/infra/lib/tesseractl/json.py"
chmod 666 "$TMP/clone-plant/infra/lib/tesseractl/json.py"
out="$(run "$TMP/clone-plant/infra/tesseractl.sh" APP_HOME="$TMP/not-this")"
expect "a planted world-writable file in the package folder is refused" "yes" \
    "$(grep -q "json.py is writable by every user" <<<"$out" && echo yes)"
make_tree "$TMP/clone-missing"
rm "$TMP/clone-missing/infra/lib/tesseractl/schema.json"
out="$(run "$TMP/clone-missing/infra/tesseractl.sh" APP_HOME="$TMP/not-this")"
expect "a missing schema.json is reported" "yes" \
    "$(grep -q "schema.json is missing" <<<"$out" && echo yes)"

if [[ "$EUID" -eq 0 ]] && id nobody >/dev/null 2>&1; then
    # 3. Owned by an account that is neither root nor the operator.
    make_tree "$TMP/clone-owned"
    chown nobody "$TMP/clone-owned/infra/lib/tesseractl/rules.py"
    out="$(run "$TMP/clone-owned/infra/tesseractl.sh" APP_HOME="$TMP/not-this" SUDO_UID=)"
    expect "a module owned by another account is refused" "yes" \
        "$(grep -q "rules.py is owned by nobody, neither root nor you" <<<"$out" && echo yes)"
    # ... and accepted when that account is the operator who ran sudo.
    out="$(run "$TMP/clone-owned/infra/tesseractl.sh" APP_HOME="$TMP/not-this" \
           SUDO_UID="$(id -u nobody)" WSI_ENV="$ENV_FILE" -- config get JWT_TTL_SECONDS)"
    expect "the operator's own module is fine" "JWT_TTL_SECONDS  12 h  (wsi.env)" "$out"

    # 4. Not root, no terminal: told to use sudo (never a traceback).
    make_tree "$TMP/clone-user"
    if command -v runuser >/dev/null 2>&1; then
        out="$(cd / && runuser -u nobody -- env APP_HOME="$TMP/not-this" \
               bash "$TMP/clone-user/infra/tesseractl.sh" status 2>&1 </dev/null)"
        expect "not root: asked to use sudo" "tesseractl needs root. Run: sudo tesseractl" "$out"
    else
        printf 'note - not-root case not exercised (no runuser)\n'
    fi
else
    printf 'note - ownership and not-root cases not exercised (needs root)\n'
fi

# 5. A good tree runs: --help, and a read of a setting from WSI_ENV.
make_tree "$TMP/clone"
if [[ "$EUID" -eq 0 ]]; then
    out="$(run "$TMP/clone/infra/tesseractl.sh" APP_HOME="$TMP/not-this" -- --help)"
    expect "--help works" "yes" "$(grep -q "usage: tesseractl" <<<"$out" && echo yes)"
    out="$(run "$TMP/clone/infra/tesseractl.sh" APP_HOME="$TMP/not-this" WSI_ENV="$ENV_FILE" \
           -- config get JWT_TTL_SECONDS)"
    expect "config get reads wsi.env" "JWT_TTL_SECONDS  12 h  (wsi.env)" "$out"
    expect "no .pyc written into the clone" "" \
        "$(find "$TMP/clone" -name '*.pyc' -o -name __pycache__)"

    # 6. The launcher install.sh writes runs the clone's tesseractl.sh, also
    #    for a clone path with a space, and replaces a planted symlink.
    mkdir -p "$TMP/bin" "$TMP/with space"
    make_tree "$TMP/with space/wsi"
    ln -s "$TMP/elsewhere" "$TMP/bin/tesseractl"
    (
        # shellcheck source=../lib/wsi-common.sh
        . "$REPO/infra/lib/wsi-common.sh"
        wsi_install_tesseractl_shim "$TMP/bin/tesseractl" "$TMP/with space/wsi"
    )
    expect "the launcher replaced the symlink" "no" \
        "$( [[ -L "$TMP/bin/tesseractl" ]] && echo yes || echo no)"
    expect "the launcher is 0755" "755" "$(stat -c '%a' "$TMP/bin/tesseractl")"
    expect "nothing else is left in its folder" "tesseractl" "$(ls -A "$TMP/bin")"
    out="$(cd / && env APP_HOME="$TMP/not-this" WSI_ENV="$ENV_FILE" \
           "$TMP/bin/tesseractl" config get JWT_TTL_SECONDS 2>&1 </dev/null)"
    expect "the launcher runs the clone's tesseractl" "JWT_TTL_SECONDS  12 h  (wsi.env)" "$out"
else
    printf 'note - run cases not exercised (needs root)\n'
fi

printf -- '--------------------------------------------------------------\n'
if [[ "$fails" -eq 0 ]]; then
    printf 'PASS - tesseractl.sh refuses an untrusted tree and runs from a good one\n'
else
    exit 1
fi
