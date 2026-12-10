#!/bin/bash
# v31: hits that don't count write nothing to KV; a counted click writes
# exactly clicks:, daily: and first:; own-site referers and clicks within
# 3 minutes of POST /add for the video are not counted; /hits still works.
# Run from anywhere: test/v31-kv-writes.sh
source "$(dirname "$0")/_dev.sh"

DEV_VARS=(--var "LINK_HOSTS:go.onezine.studio,go.petrgardian.com")

V1=VVVVVVVVVV1   # plain link, used for the write-count checks
V2=VVVVVVVVVV2   # created through /add during the test
V3=VVVVVVVVVV3   # added: stamp seeded 200 s in the past
N=instagram-onezine
A=https://onezine.studio

# live: seeded so the fake video IDs don't fail the oEmbed live check.
for v in $V1 $V2 $V3; do put "live:$v" 1; done
put "slug:$V1" "$A"
put "slug:$V3" "$A"
put "slug:$N" "$A"
put "title:$N" "Instagram OneZine"
put "added:$V3" "$(( $(date +%s) * 1000 - 200000 ))"
put hits '[{"t":"2026-12-09T00:00:00Z","slug":"x","ok":false,"reason":"crawler user agent"}]'
put index "[\"$V1\",\"$V3\",\"$N\"]"

CHROME='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
HTML='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
# hit <slug> <referer> [ua] [accept] → status code
hit() {
  curl -s -o /dev/null -w '%{http_code}' "$BASE/v/$1" \
    -H "User-Agent: ${3:-$CHROME}" -H "Accept: ${4:-$HTML}" ${2:+-H "Referer: $2"}
}
settle() { sleep 2; }   # finishClick runs in waitUntil, after the 302
clicks() { get "clicks:$1"; }
logged() { grep -c "$1" "$STATE/dev.log"; }

start_dev
echo "v31 KV writes and link checks"

before=$(keys)
check "crawler hit redirects"    [ "$(hit $V1 https://www.youtube.com/ 'facebookexternalhit/1.1')" = 302 ]
check "non-HTML hit redirects"   [ "$(hit $V1 https://www.youtube.com/ "$CHROME" '*/*')" = 302 ]
settle
check "crawler + non-HTML hits create no keys" [ "$(keys)" = "$before" ]

check "human hit redirects" [ "$(hit $V1 https://www.youtube.com/)" = 302 ]
settle
new=$(comm -13 <(echo "$before") <(keys) | tr '\n' ' ')
echo "  new keys after a human hit: $new"
check "human hit adds exactly clicks:, daily:, first:" \
  [ "$new" = "clicks:$V1 daily:$V1 first:$V1 " ]
check "nothing removed by the human hit" [ -z "$(comm -23 <(echo "$before") <(keys))" ]
check "clicks:$V1 is 1" [ "$(clicks $V1)" = 1 ]

before=$(keys)
hit $V1 https://onezine.studio/ >/dev/null
hit $V1 https://go.petrgardian.com/v/x >/dev/null
hit $V1 https://project.petrgardian.com/ >/dev/null
settle
check "own-site referers not counted (still 1)" [ "$(clicks $V1)" = 1 ]
check "own-site referers write nothing" [ "$(keys)" = "$before" ]
check "own-site referer reason logged" [ "$(logged '"reason":"own-site referer"')" -ge 3 ]
hit $V1 https://m.youtube.com/ >/dev/null
settle
check "second YouTube click counted (2)" [ "$(clicks $V1)" = 2 ]

r=$(add $V2 $A "")
check "/add creates the link" has "$r" '"existing":false'
check "/add stamps added:$V2" [ -n "$(get "added:$V2")" ]
hit $V2 https://www.youtube.com/ >/dev/null
settle
check "click within 3 min of /add not counted" bash -c "! grep -qx 'clicks:$V2' <<< '$(keys)'"
check "quiet-period reason logged" [ "$(logged '"reason":"within 3 min of link creation"')" -ge 1 ]

hit $V3 https://www.youtube.com/ >/dev/null
settle
check "click 200 s after /add counted" [ "$(clicks $V3)" = 1 ]

hit $N https://www.instagram.com/ >/dev/null
settle
check "named link counted (no quiet-period rule)" [ "$(clicks $N)" = 1 ]

check "a JSON hit line is logged with sec-fetch-site" [ "$(logged '"event":"hit".*"sec-fetch-site"')" -ge 1 ]
check "unknown link logged, not stored" [ "$(hit nosuchlink https://www.youtube.com/)" = 302 ]
check "no bots:, hits:ok keys created" bash -c "! grep -q '^bots:\|^hits:ok' <<< '$(keys)'"
check "hits log left as seeded" [ "$(get hits)" = '[{"t":"2026-12-09T00:00:00Z","slug":"x","ok":false,"reason":"crawler user agent"}]' ]

code=$(curl -s -o "$STATE/hits.html" -w '%{http_code}' "$BASE/hits?key=$KEY")
check "/hits returns 200" [ "$code" = 200 ]
check "/hits says logging moved"  grep -q 'moved to Workers Logs in v31' "$STATE/hits.html"
check "/hits still shows the old log" grep -q 'crawler user agent' "$STATE/hits.html"
check "/hits without key is 404" [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/hits")" = 404 ]
finish
