#!/bin/bash
# v30: the Label box's page-drawn dropdown. Switching destination clears a
# label the new one doesn't use, keeps one used on both; the list opens in
# full on focus, filters as you type, and takes arrows, Enter, Escape, ×.
# Run from anywhere: test/v30-label-combobox.sh
# Needs network once to install jsdom into a temp folder (not the repo).
source "$(dirname "$0")/_dev.sh"

# The v29 links plus "shared", a label used on both destinations.
seed_both "AAAAAAAAAA6~shared|$A" "AAAAAAAAAA7~shared|$B"
setup_jsdom

start_dev
echo "v30 label combobox"
o=$(dashboard_form v30-form.cjs)
v() { pick "$o" "$1"; }

check "input is a combobox, list is a listbox"        [ "$(v roles.input)$(v roles.list)" = '"combobox""listbox"' ]
check "input keeps its <label>"                       [ "$(v roles.labelFor)" = true ]

check "Project Finder list on focus"                  [ "$(v pf_open)" = '["projectpin","shared"]' ]
check "projectpin picked by click"                    [ "$(v pf_picked)" = '"projectpin"' ]
check "list closes after a pick"                      [ "$(v pf_closed_after_pick)" = true ]
check "switch to OneZine clears projectpin"           [ "$(v oz_label_after_switch)" = '""' ]
check "OneZine then shows pin (full list)"            [ "$(v oz_list_after_switch)" = '["pin","newsletter","shared"]' ]

check "label used on both survives the switch"        [ "$(v shared_after_switch)" = '"shared"' ]
check "after the switch the list opens in full"       [ "$(v shared_list_on_open)" = '["projectpin","shared"]' ]

check "empty box on focus shows the full list"        [ "$(v empty_focus)" = '["pin","newsletter","shared"]' ]
check "aria-expanded true when open"                  [ "$(v aria_open.expanded)" = '"true"' ]

check "typing filters (ne → newsletter)"              [ "$(v filtered)" = '["newsletter"]' ]
check "no match shows only the New label hint"        [ "$(v no_match)" = '["New label"]' ]
check "hint is marked as a hint"                      [ "$(v no_match_hint)" = true ]
check "typing p filters to pin"                       [ "$(v filter_p)" = '["pin"]' ]
check "ArrowDown sets aria-activedescendant"          [ "$(v aria_after_down.active)" = '"label-opt-0"' ]
check "× shown while the box has text"                [ "$(v clear_visible_while_typed)" = true ]
check "Enter picks the highlighted label"             [ "$(v enter_picked)" = '"pin"' ]
check "Enter closes the list"                         [ "$(v enter_closed)" = true ]
check "Enter on a pick doesn't submit the form"       [ "$(v enter_did_not_submit)" = true ]
check "Escape closes an open list"                    bash -c "[ '$(v escape_open_before)' = true ] && [ '$(v escape_closed)' = true ]"
check "aria-expanded false after Escape"              [ "$(v aria_after_escape.expanded)" = '"false"' ]
check "× clears the label"                            [ "$(v after_clear_value)" = '""' ]
check "× hides itself when empty"                     [ "$(v clear_hidden_after)" = true ]
check "clicking outside closes the list"              [ "$(v outside_closed)" = true ]
check "Other… shows no list"                          [ "$(v other_list)" = null ]

# /add unchanged: empty and typed labels, then the new label is offered.
r=$(add AAAAAAAAAA1 $A "");    check "empty label returns the existing default link" has "$r" '"existing":true,'
r=$(add AAAAAAAAAA1 $A story); check "new typed label creates a link"                has "$r" '"existing":false,'
o=$(dashboard_form v30-form.cjs)
check "story offered for OneZine after it's used" has "$(v empty_focus)" '"story"'
finish
