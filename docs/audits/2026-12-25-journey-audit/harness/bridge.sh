#!/usr/bin/env bash
# Call an instance's bridge directly, with the token from its lock file.
# The token is never printed.
#
#   AUDIT_ROOT=... ./bridge.sh <name> GET /status
#   AUDIT_ROOT=... ./bridge.sh <name> POST /recipes/demo/run '{"vars":{}}'
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
name="$1"
method="$2"
route="$3"
body="${4:-}"
lock="$(ls -t "$AUDIT_ROOT/homes/$name"/.claude/ide/*.lock 2>/dev/null | head -1)"
[ -n "$lock" ] || { echo "no bridge lock file for $name" >&2; exit 1; }
port="$(basename "$lock" .lock)"
token="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["authToken"])' "$lock")"
args=(-s -S -X "$method" -H "Authorization: Bearer $token" --max-time "${BRIDGE_TIMEOUT:-30}")
if [ -n "$body" ]; then args+=(-H "Content-Type: application/json" --data "$body"); fi
curl "${args[@]}" "http://127.0.0.1:$port$route"
