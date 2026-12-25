#!/usr/bin/env bash
# Run a command the way a newcomer's shell would: a throwaway HOME, and an
# environment that carries nothing from the shell that launched the audit
# except what the network needs.
#
#   AUDIT_ROOT=/some/scratch/dir ./auditenv.sh <home-name> <command> [args...]
#
# The npm global prefix is pointed inside the throwaway home (as version-manager
# installs do), so "npm install -g" never touches the machine's own Node.
#
# AUDIT_PATH replaces the inherited PATH. This audit used it to keep a signed-in
# model CLI on the audit machine out of reach of the product under test.
set -euo pipefail
: "${AUDIT_ROOT:?set AUDIT_ROOT to a scratch directory}"
name="$1"
shift
H="$AUDIT_ROOT/homes/$name"
mkdir -p "$H"

keep=()
for v in HTTPS_PROXY https_proxy NO_PROXY no_proxy npm_config_https_proxy \
  npm_config_noproxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE GIT_SSL_CAINFO; do
  if [ -n "${!v:-}" ]; then keep+=("$v=${!v}"); fi
done
# Node's built-in fetch ignores HTTPS_PROXY unless told otherwise. Turning that
# on makes every node process print one experimental-feature warning that a
# newcomer would never see, so that single warning code is silenced.
if [ -n "${HTTPS_PROXY:-}" ]; then
  keep+=("NODE_USE_ENV_PROXY=1" "NODE_OPTIONS=--disable-warning=UNDICI-EHPA")
fi
# Extra variables for one command: AUDIT_EXTRA_ENV="A=1 B=2".
for kv in ${AUDIT_EXTRA_ENV:-}; do keep+=("$kv"); done

exec env -i \
  HOME="$H" USER=newcomer LOGNAME=newcomer \
  SHELL=/bin/bash TERM="${TERM:-xterm-256color}" LANG=C.UTF-8 \
  PATH="$H/.npm-global/bin:${AUDIT_PATH:-$PATH}" \
  npm_config_prefix="$H/.npm-global" \
  "${keep[@]}" "$@"
