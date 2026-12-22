#!/usr/bin/env bash
# Runs every test in the repo. Tests that need Docker run under `newgrp docker`
# because group changes do not reach an already-running shell.
set -uo pipefail

cd "$(dirname "$0")"

# Server folders are bind mounted, so tests need a data root they can write.
export MCPANEL_DATA_ROOT="${MCPANEL_DATA_ROOT:-$(mktemp -d)}"

pass=0
fail=0
declare -a failed

run() {
  local name="$1"
  shift
  printf '\n=== %s ===\n' "$name"
  if "$@"; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    failed+=("$name")
  fi
}

docker_run() {
  local name="$1"
  local cmd="$2"
  printf '\n=== %s ===\n' "$name"
  if newgrp docker <<INNER
cd "$(pwd)/$3"
$cmd
INNER
  then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    failed+=("$name")
  fi
}

echo "=== typecheck ==="
if npx tsc --noEmit; then pass=$((pass + 1)); else fail=$((fail + 1)); failed+=("typecheck"); fi
if (cd packages/web && npx tsc --noEmit); then pass=$((pass + 1)); else fail=$((fail + 1)); failed+=("web typecheck"); fi

run "agent: rcon parsing"   bash -lc 'cd packages/agent && npx tsx src/rcon-test.ts'
run "agent: files + backups" bash -lc 'cd packages/agent && npx tsx src/files-test.ts'
run "agent: store"          bash -lc 'cd packages/agent && npx tsx src/store-test.ts'
run "agent: agent id"       bash -lc 'cd packages/agent && npx tsx src/agent-id-test.ts'
run "agent: schedule timing" bash -lc 'cd packages/agent && npx tsx src/schedules-test.ts'
run "agent: scheduler"      bash -lc 'cd packages/agent && npx tsx src/scheduler-test.ts'
run "panel: static UI"      bash -lc 'cd packages/panel && npx tsx src/static-test.ts'
run "web: port suggestion"  bash -lc 'cd packages/web && npx tsx src/ports-test.ts'
run "panel: auth"           bash -lc 'cd packages/panel && npx tsx src/auth-test.ts'
run "panel: secret files"   bash -lc 'cd packages/panel && npx tsx src/secret-file-test.ts'
run "panel: throttle"       bash -lc 'cd packages/panel && npx tsx src/throttle-test.ts'
run "panel: throttle HTTP"  bash -lc 'cd packages/panel && npx tsx src/throttle-http-test.ts'
run "panel: passwords"      bash -lc 'cd packages/panel && npx tsx src/password-test.ts'
run "panel: roles"          bash -lc 'cd packages/panel && npx tsx src/roles-test.ts'
run "panel: multi-agent"    bash -lc 'cd packages/panel && npx tsx src/multi-agent-test.ts'
run "panel: integration"    bash -lc 'cd packages/panel && npx tsx src/integration.ts'
run "panel: version catalog" bash -lc 'cd packages/panel && npx tsx src/versions-test.ts'
run "panel: server removal" bash -lc 'cd packages/panel && npx tsx src/removal-test.ts'
run "panel: restart resync" bash -lc 'cd packages/panel && npx tsx src/resync-test.ts'

docker_run "agent: docker lifecycle"  "npx tsx src/smoke.ts"          packages/agent
docker_run "agent: console relay"     "npx tsx src/console-smoke.ts"  packages/agent
docker_run "agent: console attach"    "npx tsx src/attach-test.ts"    packages/agent
docker_run "panel: full stack"        "npx tsx src/fullstack.ts"      packages/panel
docker_run "panel: create API"        "npx tsx src/create-test.ts"    packages/panel
docker_run "panel: files API"         "npx tsx src/files-api-test.ts" packages/panel
docker_run "panel: metrics end-to-end" "npx tsx src/metrics-test.ts"  packages/panel
run "panel: modrinth parsing" bash -lc 'cd packages/panel && npx tsx src/mods-test.ts'
docker_run "panel: rcon passwords"     "npx tsx src/rcon-password-test.ts" packages/panel
docker_run "panel: mods live"          "npx tsx src/mods-live-test.ts" packages/panel
docker_run "panel: schedules API"      "npx tsx src/schedules-api-test.ts" packages/panel
docker_run "agent: scheduler live"     "npx tsx src/scheduler-live-test.ts" packages/agent
docker_run "panel: rcon live"          "npx tsx src/rcon-password-live-test.ts" packages/panel

if [[ "${MCPANEL_SKIP_BROWSER:-0}" != "1" ]]; then
  docker_run "web: browser UI" \
    "CHROMIUM_PATH=\${CHROMIUM_PATH:-} npx tsx src/browser-test.ts" packages/web
fi

printf '\n=========================\n'
printf 'suites passed: %d\n' "$pass"
printf 'suites failed: %d\n' "$fail"
if [[ $fail -gt 0 ]]; then
  printf 'failed: %s\n' "${failed[*]}"
  exit 1
fi
