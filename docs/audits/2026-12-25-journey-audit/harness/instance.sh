#!/usr/bin/env bash
# One isolated install: a throwaway home, a bridge, and a dashboard on its own
# port. Instances never see each other, because the dashboard finds its bridge
# through a lock file under the instance's own home.
#
#   AUDIT_ROOT=... ./instance.sh up   <name> <published|main> <dashboard-port>
#   AUDIT_ROOT=... ./instance.sh down <name>
#   AUDIT_ROOT=... ./instance.sh info <name>
#   AUDIT_ROOT=... ./instance.sh restart-bridge <name>
#   AUDIT_ROOT=... ./instance.sh stop-bridge <name>
#
# "published" installs the package from the registry. "main" installs the
# tarball packed from the checkout at $AUDIT_ROOT/work/main-pack/. Both pair
# with the same dashboard build at $AUDIT_ROOT/dashboard-shared, which is what a
# newcomer gets: the README has them clone the default branch for the dashboard.
#
# The bridge is started with the arguments "patchwork start" passes to it, on
# its own, because the audit machine has no interactive model CLI.
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
here="$(cd "$(dirname "$0")" && pwd)"
action="$1"
name="$2"
H="$AUDIT_ROOT/homes/$name"
PUBLISHED_VERSION="${PUBLISHED_VERSION:-1.2.7}"

lock_port() {
  local f
  f="$(ls -t "$H"/.claude/ide/*.lock 2>/dev/null | head -1 || true)"
  [ -n "$f" ] && basename "$f" .lock
}

start_bridge() {
  rm -f "$H"/.claude/ide/*.lock
  "$here/serve.sh" "$name" bridge projects/demo-app \
    'patchwork --workspace "$HOME/projects/demo-app" --driver subprocess --full' >/dev/null
  for _ in $(seq 1 40); do
    [ -n "$(lock_port)" ] && break
    sleep 0.5
  done
  [ -n "$(lock_port)" ] || { echo "bridge did not write a lock file; see logs/$name-bridge.log" >&2; exit 1; }
}

write_info() {
  local variant port
  variant="$(cat "$H/.audit-variant")"
  port="$(cat "$H/.audit-dashboard-port")"
  cat >"$H/instance.json" <<JSON
{
  "name": "$name",
  "variant": "$variant",
  "home": "$H",
  "dashboard": "http://localhost:$port/dashboard",
  "dashboardPort": $port,
  "bridgePort": $(lock_port),
  "workspace": "$H/projects/demo-app"
}
JSON
}

case "$action" in
  up)
    variant="$3"
    port="$4"
    [ -e "$H/.patchwork" ] && { echo "$name already exists; run down and remove it first" >&2; exit 1; }
    "$here/auditenv.sh" "$name" bash -c '
      git config --global user.name "Sam Newcomer"
      git config --global user.email "sam@example.test"
      git config --global init.defaultBranch main
      mkdir -p ~/projects/demo-app && cd ~/projects/demo-app && git init -q
      printf "# demo-app\n" > README.md && git add . && git commit -q -m "Start demo app"
      printf "console.log(\"hello\");\n" > index.js && git add . && git commit -q -m "Add entry point"
      printf "export const add = (a, b) => a + b;\n" > math.js && git add . && git commit -q -m "Add math helper"
    '
    case "$variant" in
      published) spec="patchwork-os@$PUBLISHED_VERSION" ;;
      main) spec="$(ls "$AUDIT_ROOT"/work/main-pack/*.tgz | head -1)" ;;
      *) echo "variant must be published or main" >&2; exit 2 ;;
    esac
    "$here/auditenv.sh" "$name" npm install -g "$spec" >"$AUDIT_ROOT/logs/$name-install.log" 2>&1
    "$here/auditenv.sh" "$name" patchwork-os init >"$AUDIT_ROOT/logs/$name-init.log" 2>&1
    echo "$variant" >"$H/.audit-variant"
    echo "$port" >"$H/.audit-dashboard-port"
    start_bridge
    "$here/serve.sh" "$name" dashboard "$AUDIT_ROOT/dashboard-shared" \
      "set -a; . \"\$HOME/.patchwork/.env\"; set +a; exec npx next start -p $port" >/dev/null
    for _ in $(seq 1 40); do
      curl -s -o /dev/null "http://localhost:$port/dashboard/login" && break
      sleep 0.5
    done
    write_info
    cat "$H/instance.json"
    ;;
  down)
    "$here/procs.sh" "$name" stop >/dev/null || true
    echo "stopped $name"
    ;;
  stop-bridge)
    "$here/procs.sh" "$name" stop 'patchwork --workspace' >/dev/null || true
    echo "bridge stopped for $name"
    ;;
  restart-bridge)
    "$here/procs.sh" "$name" stop 'patchwork --workspace' >/dev/null || true
    sleep 1
    start_bridge
    write_info
    cat "$H/instance.json"
    ;;
  info)
    write_info
    cat "$H/instance.json"
    ;;
  *)
    echo "usage: instance.sh up|down|info|restart-bridge|stop-bridge <name> ..." >&2
    exit 2
    ;;
esac
