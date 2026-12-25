#!/usr/bin/env bash
# Put an instance into one of the states a journey starts from. Everything it
# creates is synthetic and lives inside the instance's throwaway home.
#
#   AUDIT_ROOT=... ./seed.sh <instance> approval
#       An agent asks the bridge to delete notes/old-draft.md in the demo
#       project. The call is held for approval and stays held until someone
#       decides in the dashboard. Its outcome lands in <home>/approval-outcome.json.
#
#   AUDIT_ROOT=... ./seed.sh <instance> failure
#       Two scheduled recipes run every minute until one of them has succeeded
#       three times and then failed once (its input file is removed), then both
#       are put back on a nightly schedule. Takes about five minutes.
#
#   AUDIT_ROOT=... ./seed.sh <instance> first-run
#       Runs the zero-connector recipe once, so there is one finished run and
#       one inbox item.
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
here="$(cd "$(dirname "$0")" && pwd)"
name="$1"
what="$2"
H="$AUDIT_ROOT/homes/$name"

count_runs() {
  "$here/bridge.sh" "$name" GET /runs | python3 -c '
import json, sys
d = json.load(sys.stdin)
runs = d if isinstance(d, list) else (d.get("runs") or [])
print(sum(1 for r in runs if r.get("recipeName") == sys.argv[1] and r.get("status") == sys.argv[2]))
' "$1" "$2"
}

wait_runs() {
  for _ in $(seq 1 90); do
    [ "$(count_runs "$1" "$2")" -ge "$3" ] && return 0
    sleep 5
  done
  echo "timed out waiting for $3 $2 run(s) of $1" >&2
  return 1
}

case "$what" in
  approval)
    mkdir -p "$H/projects/demo-app/notes"
    printf '# Old draft\n\nSuperseded by the release plan. Safe to remove.\n' \
      >"$H/projects/demo-app/notes/old-draft.md"
    rm -f "$H/approval-outcome.json"
    AGENT_TRANSPORT="${AGENT_TRANSPORT:-ws}" setsid nohup node "$here/agent-call.cjs" "$name" call deleteFile \
      '{"filePath":"notes/old-draft.md","useTrash":false}' "${APPROVAL_WAIT_SECONDS:-3600}" \
      >"$H/approval-outcome.json" 2>&1 </dev/null &
    sleep 2
    echo "an agent is now waiting for approval to delete notes/old-draft.md (outcome: $H/approval-outcome.json)"
    ;;
  failure)
    cp "$here/seeds/nightly-digest.yaml" "$here/seeds/report-check.yaml" "$H/.patchwork/recipes/"
    mkdir -p "$H/projects/demo-app/reports"
    printf 'region,orders\nnorth,12\nsouth,9\n' >"$H/projects/demo-app/reports/latest.csv"
    "$here/instance.sh" restart-bridge "$name" >/dev/null
    wait_runs report-check done 3
    rm -f "$H/projects/demo-app/reports/latest.csv"
    wait_runs report-check error 1
    sed -i 's/at: "\* \* \* \* \*"/at: "0 2 * * *"/' \
      "$H/.patchwork/recipes/nightly-digest.yaml" "$H/.patchwork/recipes/report-check.yaml"
    "$here/instance.sh" restart-bridge "$name" >/dev/null
    echo "report-check: $(count_runs report-check done) done, $(count_runs report-check error) error; nightly-digest: $(count_runs nightly-digest done) done"
    ;;
  first-run)
    "$here/auditenv.sh" "$name" bash -c 'cd ~/projects/demo-app && patchwork recipe run daily-status' >/dev/null
    wait_runs daily-status done 1
    echo "daily-status: $(count_runs daily-status done) done"
    ;;
  *)
    echo "usage: seed.sh <instance> approval|failure|first-run" >&2
    exit 2
    ;;
esac
