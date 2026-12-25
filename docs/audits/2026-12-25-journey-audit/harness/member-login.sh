#!/usr/bin/env bash
# Give an instance one named member who can sign in, the way an operator would:
# a roster file, then `patchwork members set-password` typed at a terminal.
# Restarts the bridge and the dashboard so both see the login.
#
#   AUDIT_ROOT=... ./member-login.sh <instance>
#
# The member is "dana" (Dana Reviewer), password in $AUDIT_ROOT/work/member-password.
# Everything is synthetic and stays inside the instance's throwaway home.
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
here="$(cd "$(dirname "$0")" && pwd)"
name="$1"
H="$AUDIT_ROOT/homes/$name"
port="$(cat "$H/.audit-dashboard-port")"
mkdir -p "$AUDIT_ROOT/work"
pw_file="$AUDIT_ROOT/work/member-password"
[ -s "$pw_file" ] || printf 'correct-horse-battery-staple\n' >"$pw_file"
pw="$(cat "$pw_file")"

cat >"$H/.patchwork/members.json" <<'JSON'
{
  "members": [
    { "id": "dana", "displayName": "Dana Reviewer", "kind": "human", "roles": ["owner", "approver"], "active": true }
  ]
}
JSON

# The command refuses anything but a terminal, so it gets one, with the
# password typed at a person's pace.
(sleep 1.5; printf '%s\n' "$pw"; sleep 1.5; printf '%s\n' "$pw"; sleep 2.5) |
  "$here/auditenv.sh" "$name" script -qefc "patchwork members set-password dana" /dev/null >/dev/null 2>&1

"$here/auditenv.sh" "$name" patchwork members list | grep -q "dana  has a password" ||
  { echo "the member password was not stored" >&2; exit 1; }

"$here/instance.sh" restart-bridge "$name" >/dev/null
"$here/procs.sh" "$name" stop 'next' >/dev/null || true
sleep 1
"$here/serve.sh" "$name" dashboard "$AUDIT_ROOT/dashboard-shared" \
  "set -a; . \"\$HOME/.patchwork/.env\"; set +a; exec npx next start -p $port" >/dev/null
for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://localhost:$port/dashboard/login" && break
  sleep 0.5
done
echo "member dana can now sign in on $name"
