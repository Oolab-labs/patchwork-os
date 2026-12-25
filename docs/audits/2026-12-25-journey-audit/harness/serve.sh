#!/usr/bin/env bash
# Start a long-running command for one throwaway home, detached, with its
# output in logs/<home>-<label>.log. Stop it with procs.sh.
#
#   AUDIT_ROOT=... ./serve.sh <home-name> <label> <cwd> '<command line>'
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
here="$(cd "$(dirname "$0")" && pwd)"
home="$1"
label="$2"
cwd="$3"
shift 3
H="$AUDIT_ROOT/homes/$home"
case "$cwd" in
  /*) dir="$cwd" ;;
  *) dir="$H/$cwd" ;;
esac
mkdir -p "$AUDIT_ROOT/logs"
log="$AUDIT_ROOT/logs/$home-$label.log"
cd "$dir"
setsid nohup "$here/auditenv.sh" "$home" bash -c "$*" >"$log" 2>&1 </dev/null &
echo "started $label for $home (log: $log)"
