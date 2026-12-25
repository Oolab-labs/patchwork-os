#!/usr/bin/env bash
# List (or stop) the processes that belong to one throwaway home. A process
# belongs to it when its environment carries that HOME, so nothing the audit
# did not start can match.
#
#   AUDIT_ROOT=... ./procs.sh <home-name>          # list
#   AUDIT_ROOT=... ./procs.sh <home-name> stop     # SIGTERM, then SIGKILL
#   AUDIT_ROOT=... ./procs.sh <home-name> stop <pattern>   # only matching command lines
set -uo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
name="$1"
action="${2:-list}"
pattern="${3:-}"
want="HOME=$AUDIT_ROOT/homes/$name"
pids=()
for d in /proc/[0-9]*; do
  pid="${d#/proc/}"
  [ "$pid" = "$$" ] && continue
  [ -r "$d/environ" ] || continue
  # No pipelines into "grep -q" here: under pipefail, grep closing the pipe
  # early makes the pipeline fail, and a process that matches reads as absent.
  env_lines="$(cat "$d/environ" 2>/dev/null | tr '\0' '\n')" || true
  if grep -qxF "$want" <<<"$env_lines"; then
    cmd="$(cat "$d/cmdline" 2>/dev/null | tr '\0' ' ')" || true
    if [ -n "$pattern" ] && ! grep -qE "$pattern" <<<"$cmd"; then continue; fi
    pids+=("$pid")
    printf '%s\t%s\n' "$pid" "${cmd:0:160}"
  fi
done
if [ "$action" = "stop" ] && [ "${#pids[@]}" -gt 0 ]; then
  kill "${pids[@]}" 2>/dev/null
  sleep 2
  for pid in "${pids[@]}"; do kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null; done
  echo "stopped ${#pids[@]} process(es)"
fi
exit 0
