#!/usr/bin/env bash
# The checks behind the report's ten findings, one instance at a time. Each
# exits 1 while its problem is present and 0 once it is gone.
#
#   AUDIT_ROOT=... ./run-ten.sh <instance> <dashboard-url>
#
# The instance must hold one failed run (harness/seed.sh <i> failure). Finding
# 5 gives it a named member with a login, so it runs last.
set -uo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to the audit scratch directory}"
cd "$(dirname "$0")"
i="$1"; u="$2"
# A check that failed half-way can leave its request waiting; reject leftovers.
clear_queue() {
  ../harness/bridge.sh "$i" GET /approvals 2>/dev/null |
    python3 -c 'import json,sys; [print(a["callId"]) for a in json.load(sys.stdin)]' 2>/dev/null |
    while read -r id; do ../harness/bridge.sh "$i" POST "/reject/$id" '{}' >/dev/null 2>&1; done
}
run() {
  clear_queue
  local n="$1"; shift
  local out code
  out="$(timeout 420 "$@" 2>&1)"; code=$?
  case $code in 0) s="absent" ;; 1) s="PRESENT" ;; *) s="COULD NOT RUN ($code)" ;; esac
  printf '%-4s %-20s %s\n     %s\n' "$n" "$s" "$(basename "$2" .cjs)" "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-260)"
}
run 1 node phone-network-address-cannot-sign-in.cjs "$i" "$u"
run 2a node j3s-butler-one-word-one-tap.cjs "$i" "$u"
run 2b node j3s-overview-approve-without-target.cjs "$i" "$u"
run 2c node j3a-request-page-one-click-approve.cjs "$i" "$u"
run 3 node r2-readme-path-corrected.cjs "$i" "$u"
run 4 node r2-abandoned-request-corrected.cjs "$i" "$u"
run 6 node r2-phone-card-corrected.cjs "$i" "$u"
run 7 node run-on-event-recipe-reports-done.cjs "$i" "$u"
run 8 node r2-all-clear-corrected.cjs "$i" "$u"
run 9a node recipe-page-has-no-run-control.cjs "$i" "$u"
run 9b node r2-recipe-page-links-corrected.cjs "$i" "$u"
run 10a node sp-default-simple-is-lost.cjs "$i" "$u"
run 10b node sp-phone-menu-is-the-advanced-one.cjs "$i" "$u"
../harness/member-login.sh "$i" >/dev/null 2>&1
run 5 node approver-recorded-but-shown-nowhere.cjs "$i" "$u"
run 5r node r2-approver-shown-nowhere-corrected.cjs "$i" "$u"
