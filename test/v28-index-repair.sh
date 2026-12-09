#!/bin/bash
# v28: re-submitting a link that exists but dropped out of the index puts
# it back, and an unlabelled re-submit reuses it instead of making "-2".
# Run from anywhere: test/v28-index-repair.sh
source "$(dirname "$0")/_dev.sh"

V=AAAAAAAAAAA
A=https://onezine.studio
B=https://project.petrgardian.com

# Only the bare link is in the index; the rest exist but dropped out.
put index "[\"$V\"]"
put "slug:$V" "$A"
put "slug:$V~pin" "$A"
put "slug:$V~projectpin" "$B"
put "slug:$V~project" "$B"

start_dev
echo "v28 index repair"
# Unlabelled first: once ~projectpin is back in the index it would be
# returned as the matching link instead, which is also correct.
r=$(add $V $B "");         check "unlabelled re-submit reuses ~project, no -2" has "$r" "\"slug\":\"$V~project\""
r=$(add $V $A pin);        check "pin re-submit returns existing"        has "$r" '"existing":true,'
r=$(add $V $B projectpin); check "projectpin re-submit returns existing" has "$r" '"existing":true,'
r=$(add $V $A "");         check "bare link re-submit returns existing"  has "$r" "\"slug\":\"$V\""
r=$(add $V https://example.com/ "")
check "new destination still creates a link" has "$r" '"existing":false'
stop_dev

idx=$(get index)
for s in "$V~pin" "$V~projectpin" "$V~project" "$V~example"; do
  check "index contains $s" has "$idx" "\"$s\""
done
check "no -2 duplicate created" bash -c "[[ '$idx' != *'-2'* ]]"
finish
