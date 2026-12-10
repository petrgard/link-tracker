# Shared helpers for the local tests. Sourced, not run.
# Starts `wrangler dev` against a throwaway local KV in a temp folder.
# Never touches production: everything is --local.

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE=$(mktemp -d)
PORT=${PORT:-8799}
BASE="http://localhost:$PORT"
KEY=testkey
DESTS="OneZine=https://onezine.studio,Project Finder=https://project.petrgardian.com"
PASS=0
FAIL=0

cd "$ROOT" || exit 1

put() { npx --yes wrangler kv key put --local --persist-to "$STATE" --binding TRACK_KV "$1" "$2" >/dev/null 2>&1; }
get() { npx --yes wrangler kv key get --local --persist-to "$STATE" --binding TRACK_KV "$1" 2>/dev/null; }
# keys → every key name in the local KV, one per line, sorted
keys() {
  npx --yes wrangler kv key list --local --persist-to "$STATE" --binding TRACK_KV 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const k of JSON.parse(s))console.log(k.name)})' | sort
}

start_dev() {
  npx --yes wrangler dev --local --persist-to "$STATE" --port "$PORT" \
    --var "DASHBOARD_KEY:$KEY" --var "DESTINATIONS:$DESTS" "${DEV_VARS[@]}" \
    > "$STATE/dev.log" 2>&1 &
  DEV=$!
  for _ in $(seq 1 60); do
    curl -s "$BASE/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "wrangler dev did not start; log: $STATE/dev.log"; exit 1
}

stop_dev() {
  kill "$DEV" 2>/dev/null
  pkill -f "wrangler dev --local --persist-to $STATE" 2>/dev/null
  wait "$DEV" 2>/dev/null
}

# add <video id> <destination> <label>  → prints the JSON reply
add() {
  curl -s "$BASE/add" -H 'content-type: application/json' \
    -d "{\"key\":\"$KEY\",\"url\":\"https://youtu.be/$1\",\"destination\":\"$2\",\"label\":\"$3\"}"
}

# check <description> <command...>  → runs the command, records pass/fail
check() {
  local what=$1; shift
  if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); echo "  ok    $what"
  else FAIL=$((FAIL + 1)); echo "  FAIL  $what"; fi
}

# has <haystack> <needle>
has() { [[ "$1" == *"$2"* ]]; }

finish() {
  stop_dev
  echo "$PASS passed, $FAIL failed"
  [ "$FAIL" -eq 0 ] && rm -rf "$STATE"
  [ "$FAIL" -eq 0 ]
}

# ── shared by the form tests (v29, v30) ──────────────────────────────
A=https://onezine.studio          # OneZine; blank label gives "onezine"
B=https://project.petrgardian.com # Project Finder; blank label gives "project"

# Links for both destinations, written straight to local KV with an index.
# Trailing slashes on some, to check matching ignores them. pin is used
# twice, newsletter once. Extra "slug|destination" pairs can be passed.
seed_both() {
  local seed=(
    "AAAAAAAAAA1|$A"           "AAAAAAAAAA1~pin|$A/"      "AAAAAAAAAA1~project|$B"   "AAAAAAAAAA1~projectpin|$B"
    "AAAAAAAAAA2|$A"           "AAAAAAAAAA2~pin|$A"       "AAAAAAAAAA2~onezine|$A"   "AAAAAAAAAA2~projectpin|$B/"
    "AAAAAAAAAA3|$B"           "AAAAAAAAAA3~newsletter|$A"
    "$@"
  )
  local idx="" e
  for e in "${seed[@]}"; do
    put "slug:${e%%|*}" "${e#*|}"
    idx="$idx\"${e%%|*}\","
  done
  put index "[${idx%,}]"
}

# jsdom into the temp folder (not the repo); needs network.
setup_jsdom() {
  npm install --silent --prefix "$STATE/jsdom" jsdom >/dev/null 2>&1 || { echo "jsdom install failed"; exit 1; }
  export JSDOM="$STATE/jsdom/node_modules/jsdom"
}

# dashboard_form <harness.cjs> → the harness's JSON for the live dashboard
dashboard_form() {
  curl -s "$BASE/dashboard?key=$KEY" > "$STATE/dash.html"
  node "$ROOT/test/$1" "$STATE/dash.html"
}

# pick <json> <dotted.path> → JSON of that value
pick() { node -e 'const o=JSON.parse(process.argv[1]);const v=process.argv[2].split(".").reduce((a,k)=>a&&a[k],o);console.log(JSON.stringify(v))' "$1" "$2"; }
