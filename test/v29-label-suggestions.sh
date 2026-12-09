#!/bin/bash
# v29: the create form's Label box suggests labels already used on links
# to the selected destination, most used first, without the default one.
# Run from anywhere: test/v29-label-suggestions.sh
# Needs network once to install jsdom into a temp folder (not the repo).
source "$(dirname "$0")/_dev.sh"

A=https://onezine.studio          # OneZine; blank label gives "onezine"
B=https://project.petrgardian.com # Project Finder; blank label gives "project"

# Seeded links for both destinations. Trailing slashes on some, to check
# matching ignores them. pin is used twice, newsletter once.
seed=(
  "AAAAAAAAAA1|$A"           "AAAAAAAAAA1~pin|$A/"      "AAAAAAAAAA1~project|$B"   "AAAAAAAAAA1~projectpin|$B"
  "AAAAAAAAAA2|$A"           "AAAAAAAAAA2~pin|$A"       "AAAAAAAAAA2~onezine|$A"   "AAAAAAAAAA2~projectpin|$B/"
  "AAAAAAAAAA3|$B"           "AAAAAAAAAA3~newsletter|$A"
)
idx=""
for e in "${seed[@]}"; do
  put "slug:${e%%|*}" "${e#*|}"
  idx="$idx\"${e%%|*}\","
done
put index "[${idx%,}]"

JSDOM_DIR="$STATE/jsdom"
npm install --silent --prefix "$JSDOM_DIR" jsdom >/dev/null 2>&1 || { echo "jsdom install failed"; exit 1; }
export JSDOM="$JSDOM_DIR/node_modules/jsdom"

form() {
  curl -s "$BASE/dashboard?key=$KEY" > "$STATE/dash.html"
  node "$ROOT/test/v29-form.cjs" "$STATE/dash.html"
}
pick() { node -e 'const o=JSON.parse(process.argv[1]);const v=process.argv[2].split(".").reduce((a,k)=>a&&a[k],o);console.log(JSON.stringify(v))' "$1" "$2"; }

start_dev
echo "v29 label suggestions"
f=$(form)
oz=$(pick "$f" "by_choice.OneZine")
pf=$(pick "$f" "by_choice.Project Finder")
ot=$(pick "$f" "by_choice.Other…")
echo "  OneZine: $oz   Project Finder: $pf   Other: $ot"

check "Label input is wired to the datalist"     has "$(pick "$f" input_list_attr)" label-suggest
check "Label box empty by default"               [ "$(pick "$f" label_value)" = '""' ]
check "first choice's list shown on load"        [ "$(pick "$f" initial)" = "$oz" ]
check "OneZine: pin first, then newsletter"      [ "$oz" = '["pin","newsletter"]' ]
check "OneZine: no project, projectpin, onezine" bash -c "[[ '$oz' != *project* && '$oz' != *onezine* ]]"
check "Project Finder: exactly projectpin"       [ "$pf" = '["projectpin"]' ]
check "Other…: no suggestions"                   [ "$ot" = '[]' ]

r=$(add AAAAAAAAAA4 $A "")
check "empty label on a new video creates the bare link" has "$r" '"slug":"AAAAAAAAAA4","label":"","destination"'
r=$(add AAAAAAAAAA1 $A "")
check "empty label on an existing link returns existing" has "$r" '"existing":true,'
r=$(add AAAAAAAAAA1 $A story)
check "new typed label creates a new link" has "$r" '"existing":false,"link":"https://go.onezine.studio/v/AAAAAAAAAA1~story"'

f=$(form)
oz=$(pick "$f" "by_choice.OneZine")
check "story now suggested for OneZine" has "$oz" '"story"'
check "story not suggested for Project Finder" bash -c "[[ '$(pick "$f" "by_choice.Project Finder")' != *story* ]]"

# v28 behaviour still there: a link missing from the index comes back.
put "slug:AAAAAAAAAA5~pin" "$A"
put "slug:AAAAAAAAAA5" "$A"
r=$(add AAAAAAAAAA5 $A pin)
check "re-submit of unindexed link returns existing" has "$r" '"existing":true,'
stop_dev
check "re-submit restored it to the index" has "$(get index)" '"AAAAAAAAAA5~pin"'
finish
