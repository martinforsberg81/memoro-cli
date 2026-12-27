#!/usr/bin/env bash
# Makes a Claude Code cloud machine answer like a goal session on mc-server (docs/technical/mc-cloud.md).
# usage: bash cloud-setup.sh <address> <ticket> <path of the clone>
set -u
ADDRESS=$1; TICKET=$2; REPO=$(cd "$3" && pwd); ROOT=$HOME/mc; BIN=$HOME/.local/bin; CLI=$ROOT/self/memoro-cli
FAILED=(); step() { local what=$1; shift; echo "== $what"; if "$@"; then echo "ok $what"; else echo "FAILED $what"; FAILED+=("$what"); fi; }
mkdir -p "$BIN" "$ROOT/self/memoro" "$ROOT/repos" "$ROOT/runner" "$ROOT/scratch"

node24() {
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ] && return 0
  local v; v=$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c 'import json,sys; print(next(x["version"] for x in json.load(sys.stdin) if x["version"].startswith("v24.")))') || return 1
  mkdir -p "$HOME/node24" && curl -fsSL "https://nodejs.org/dist/$v/node-$v-linux-x64.tar.xz" | tar -xJ --strip-components=1 -C "$HOME/node24" || return 1
  local t; for t in node npm npx; do ln -sf "$HOME/node24/bin/$t" "$BIN/$t"; done
}
step "node 24" node24
export PATH="$BIN:$PATH"

getmc() { [ -d "$ROOT/node_modules" ] || [ -d "$CLI/node_modules" ] || (cd "$CLI" && npm install --omit=dev --no-audit --no-fund --silent); }
step "mc" getmc

# A throwaway key made on this machine, for the local test accounts only; no real key is here.
[ -s "$ROOT/self/memoro/.dev.vars" ] || echo "TOKEN_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64)" > "$ROOT/self/memoro/.dev.vars"

fetchgoal() { MC_CLOUD_ADDRESS=$ADDRESS MC_CLOUD_TICKET=$TICKET MC_WORK_ROOT=$ROOT node "$CLI/src/mc-cli.js" cloud open --clone "$REPO" --bin "$BIN"; }
step "goal and order from mc-server" fetchgoal
[ -s "$ROOT/cloud.json" ] || { echo "SETUP INCOMPLETE: mc-server gave no goal — stop here and say so"; exit 1; }
step "mc skills" mc skills sync

BRANCH=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).branch' "$ROOT/cloud.json")
branch() {
  git -C "$REPO" fetch -q --depth=300 origin "+refs/heads/main:refs/remotes/origin/main" "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH" || return 1
  [ "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || git -C "$REPO" checkout -q -B "$BRANCH" "refs/remotes/origin/$BRANCH" || return 1
  git -C "$REPO" merge-base HEAD origin/main >/dev/null
}
[ -n "${MC_CLOUD_NO_FETCH:-}" ] || step "branch and history" branch

deps() { cd "$REPO" && { [ -e node_modules ] || npm ci --no-audit --no-fund --silent; }; }
step "dependencies" deps

browser() {
  cd "$REPO" && [ -d node_modules/playwright-core ] || return 0
  local exe shell root found=1 kind old
  exe=$(node -e 'console.log(require("playwright").chromium.executablePath())') || return 1
  shell=$(node -e 'const b=JSON.parse(require("fs").readFileSync("node_modules/playwright-core/browsers.json")).browsers;console.log(b.find(x=>x.name==="chromium-headless-shell").revision)') || return 1
  root=$(dirname "$(dirname "$(dirname "$exe")")")
  [ -d "$root/chromium_headless_shell-$shell" ] && return 0
  timeout 180 npx playwright install chromium chromium-headless-shell >/dev/null 2>&1 && return 0
  # The machine's own build stands in for the one the repository names.
  for kind in chromium chromium_headless_shell; do
    old=$(ls -d "$root/$kind"-* 2>/dev/null | tail -1); [ -n "$old" ] || continue
    [ -e "$root/$kind-$shell" ] || ln -s "$old" "$root/$kind-$shell"; found=0
  done
  return $found
}
step "browser" browser

echo; echo "Put $BIN first in PATH in every command: export PATH=\"$BIN:\$PATH\""
if [ ${#FAILED[@]} -gt 0 ]; then echo "SETUP INCOMPLETE: ${FAILED[*]}"; exit 1; fi
echo "SETUP COMPLETE"
