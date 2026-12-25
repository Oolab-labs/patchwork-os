#!/usr/bin/env bash
# One step of a friction log: run a command in the newcomer environment under a
# pseudo-terminal, and append the command, its output verbatim (colour codes
# stripped), its exit code and its duration to logs/friction-<home>.log.
#
#   AUDIT_ROOT=... ./step.sh <home-name> <cwd> '<command line>'
#
# <cwd> is relative to the throwaway home unless it starts with "/".
# AUDIT_TTY=0 runs without a pseudo-terminal. AUDIT_STDIN=<file> feeds answers.
set -uo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
here="$(cd "$(dirname "$0")" && pwd)"
home="$1"
cwd="$2"
shift 2
cmd="$*"
log="$AUDIT_ROOT/logs/friction-$home.log"
mkdir -p "$AUDIT_ROOT/logs"
H="$AUDIT_ROOT/homes/$home"
mkdir -p "$H"
case "$cwd" in
  /*) dir="$cwd" ;;
  *) dir="$H/$cwd" ;;
esac
strip() { LC_ALL=C.UTF-8 sed -E 's/\x1b\[[0-9;?]*[ -\/]*[@-~]//g; s/\x1b\][^\x07]*\x07//g; s/\r$//; s/\r/\n/g; s/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]//g' | tr -d '\000' | awk 'NF || !blank { print } { blank = !NF }'; }
start="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
t0="$(date +%s.%N)"
{
  echo
  echo "=== $start"
  echo "\$ $cmd"
  echo "(in ${dir/#$H/\~})"
} >>"$log"
out="$(mktemp)"
stdin="${AUDIT_STDIN:-/dev/null}"
if [ "${AUDIT_TTY:-1}" = 1 ] && command -v script >/dev/null 2>&1; then
  (cd "$dir" && "$here/auditenv.sh" "$home" script -qefc "$cmd" /dev/null) >"$out" 2>&1 <"$stdin"
  code=$?
else
  (cd "$dir" && "$here/auditenv.sh" "$home" bash -c "$cmd") >"$out" 2>&1 <"$stdin"
  code=$?
fi
t1="$(date +%s.%N)"
dur="$(awk "BEGIN{printf \"%.1f\", $t1-$t0}")"
strip <"$out" >>"$log"
echo "=== exit $code · ${dur}s" >>"$log"
strip <"$out" | tail -n "${AUDIT_TAIL:-60}"
echo "[exit $code · ${dur}s]"
mkdir -p "$AUDIT_ROOT/logs/raw"
mv "$out" "$AUDIT_ROOT/logs/raw/$home-$(date +%H%M%S).txt"
exit "$code"
