#!/bin/bash
# v29: the create form's Label box suggests labels already used on links
# to the selected destination, most used first, without the default one.
# Run from anywhere: test/v29-label-suggestions.sh
# Needs network once to install jsdom into a temp folder (not the repo).
source "$(dirname "$0")/_dev.sh"

seed_both
setup_jsdom
form() { dashboard_form v29-form.cjs; }

start_dev
echo "v29 label suggestions"
f=$(form)
oz=$(pick "$f" "by_choice.OneZine")
pf=$(pick "$f" "by_choice.Project Finder")
ot=$(pick "$f" "by_choice.Other…")
echo "  OneZine: $oz   Project Finder: $pf   Other: $ot"

check "Label input is wired to its suggestion list" has "$(pick "$f" input_list_attr)" label-list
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
