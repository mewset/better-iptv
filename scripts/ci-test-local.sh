#!/usr/bin/env bash
#
# Run the checks from .github/workflows/test.yml locally, so a pull request
# does not go red on something that could have been caught before pushing.
#
# Usage: scripts/ci-test-local.sh [--with-build] [--verbose]
#
# Every check runs even when an earlier one fails. Output of each check goes
# to a log file and is shown only when the check fails; --verbose streams it
# instead. Exit status: 0 when every check passed, 1 when one failed, 2 on a
# usage or setup error.
#
# Kept to bash 3.2 so it runs on the bash that ships with macOS.

set -u

usage() {
    cat <<'EOF'
Usage: scripts/ci-test-local.sh [options]

Runs the same checks as the Test Build workflow (.github/workflows/test.yml).

Options:
  --with-build   also run the full Tauri build, as CI does
  --verbose      stream each check's output instead of logging it
  -h, --help     show this help
EOF
}

WITH_BUILD=0
VERBOSE=0
for arg in "$@"; do
    case "$arg" in
        --with-build) WITH_BUILD=1 ;;
        --verbose) VERBOSE=1 ;;
        -h | --help) usage; exit 0 ;;
        *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2

# --- Presentation ------------------------------------------------------------

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
    BOLD=$'\033[1m' DIM=$'\033[2m' RED=$'\033[31m' GREEN=$'\033[32m' YELLOW=$'\033[33m' RESET=$'\033[0m'
    CLEAR_LINE=$'\r\033[K'
    INTERACTIVE=1
else
    BOLD='' DIM='' RED='' GREEN='' YELLOW='' RESET='' CLEAR_LINE=''
    INTERACTIVE=0
fi

# 75 -> "1m 15s", 9 -> "9s"
duration() {
    if [ "$1" -ge 60 ]; then
        printf '%dm %02ds' $(($1 / 60)) $(($1 % 60))
    else
        printf '%ds' "$1"
    fi
}

# --- Setup checks ------------------------------------------------------------

missing=''
for tool in node npm cargo; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
done
if [ -n "$missing" ]; then
    echo "${RED}Not found on PATH:${missing}${RESET}" >&2
    echo "Install Node.js and Rust first; see Development Setup in CONTRIBUTING.md." >&2
    exit 2
fi
if [ ! -d node_modules ]; then
    echo "${RED}node_modules is missing.${RESET} Run ${BOLD}npm ci${RESET} first." >&2
    exit 2
fi

# CI installs Rust with actions-rust-lang/setup-rust-toolchain, which sets
# RUSTFLAGS="-D warnings" for the whole job. Without it here, a warning that
# clippy's -A dead_code lets through (dead code in the non-test build, for
# example) passes locally and fails "Run Rust tests" in CI. Cargo rebuilds the
# dependencies the first time it sees a different RUSTFLAGS.
export RUSTFLAGS="-D warnings"

# --- The checks --------------------------------------------------------------
#
# One entry per check, in CI's order: group|name|command. The commands are the
# ones test.yml runs, apart from the typecheck: CI does that inside the Tauri
# build (beforeBuildCommand), and Vitest does not typecheck, so without its own
# step a type error would only show up in CI or with --with-build.

CHECKS=(
    "Frontend|Lint (eslint)|npm run lint"
    "Frontend|Formatting (prettier)|npm run format:check"
    "Frontend|Tests (vitest)|npm run test:run"
    "Frontend|Tests, TZ=Pacific/Auckland|npm run test:tz"
    "Frontend|Typecheck and build (tsc, vite)|npm run build"
    "Rust|Formatting (rustfmt)|cd src-tauri && cargo fmt --check"
    "Rust|Lint (clippy)|cd src-tauri && cargo clippy --all-targets -- -D warnings -A dead_code"
    "Rust|Tests (cargo test)|cd src-tauri && cargo test"
)
if [ "$WITH_BUILD" -eq 1 ]; then
    CHECKS+=("Build|Tauri build|npm run tauri build -- --verbose")
fi

TOTAL=${#CHECKS[@]}

if [ "$VERBOSE" -eq 0 ]; then
    LOG_DIR=$(mktemp -d "${TMPDIR:-/tmp}/better-iptv-ci.XXXXXX") || exit 2
fi

trap 'echo; echo "${YELLOW}Interrupted.${RESET}"; exit 130' INT

# --- Run ---------------------------------------------------------------------

echo "${BOLD}Better IPTV local CI${RESET}"
echo "${DIM}Mirrors .github/workflows/test.yml, Rust with RUSTFLAGS=\"$RUSTFLAGS\"${RESET}"

PASSED=0
FAILED_NAMES=()
FAILED_LOGS=()
GROUP=''
STARTED=$SECONDS
i=0

for check in "${CHECKS[@]}"; do
    i=$((i + 1))
    group=${check%%|*}
    rest=${check#*|}
    name=${rest%%|*}
    command=${rest#*|}

    if [ "$group" != "$GROUP" ]; then
        GROUP=$group
        printf '\n%s\n' "${BOLD}${group}${RESET}"
    fi

    label=$(printf '  %s %-34s' "${DIM}[$i/$TOTAL]${RESET}" "$name")
    step_start=$SECONDS

    if [ "$VERBOSE" -eq 1 ]; then
        echo "  ${DIM}[$i/$TOTAL]${RESET} ${BOLD}${name}${RESET}"
        echo "  ${DIM}\$ $command${RESET}"
        (eval "$command")
        status=$?
        log=''
    else
        log="$LOG_DIR/$i-$(printf '%s' "$name" | tr -c 'A-Za-z0-9' '-').log"
        [ "$INTERACTIVE" -eq 1 ] && printf '%s %s' "$label" "${DIM}running${RESET}"
        (eval "$command") >"$log" 2>&1
        status=$?
    fi

    took=$(duration $((SECONDS - step_start)))
    [ "$INTERACTIVE" -eq 1 ] && [ "$VERBOSE" -eq 0 ] && printf '%s' "$CLEAR_LINE"

    if [ "$status" -eq 0 ]; then
        PASSED=$((PASSED + 1))
        printf '%s %s  %s\n' "$label" "${GREEN}passed${RESET}" "${DIM}${took}${RESET}"
    else
        FAILED_NAMES+=("$name")
        FAILED_LOGS+=("$log")
        printf '%s %s  %s\n' "$label" "${RED}failed${RESET}" "${DIM}${took}${RESET}"
        if [ -n "$log" ]; then
            echo "${DIM}    \$ $command${RESET}"
            tail -n 25 "$log" | sed 's/^/    | /'
            echo "${DIM}    full log: $log${RESET}"
        fi
    fi
done

# --- Summary -----------------------------------------------------------------

FAILED=${#FAILED_NAMES[@]}
echo
echo "${BOLD}Summary${RESET}  ${PASSED} passed, ${FAILED} failed, $(duration $((SECONDS - STARTED)))"

if [ "$FAILED" -eq 0 ]; then
    [ "$VERBOSE" -eq 0 ] && rm -rf "$LOG_DIR"
    if [ "$WITH_BUILD" -eq 0 ]; then
        echo "${GREEN}All checks passed.${RESET} ${DIM}CI also runs the Tauri build: --with-build to include it.${RESET}"
    else
        echo "${GREEN}All checks passed.${RESET}"
    fi
    exit 0
fi

for n in $(seq 0 $((FAILED - 1))); do
    if [ -n "${FAILED_LOGS[$n]}" ]; then
        echo "  ${RED}failed${RESET}  ${FAILED_NAMES[$n]}  ${DIM}${FAILED_LOGS[$n]}${RESET}"
    else
        echo "  ${RED}failed${RESET}  ${FAILED_NAMES[$n]}"
    fi
done
exit 1
