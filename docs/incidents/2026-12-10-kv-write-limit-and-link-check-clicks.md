# KV write limit hit; link checks counted as clicks — 8 to 10 December 2026

**Status:** fixed in v31 (10 December 2026). Inflated counts already in KV are **not** corrected yet; that is a separate job.

Figures below were measured on 10 December 2026 from Cloudflare analytics and Workers Logs, before this session, and are taken as given here (not re-measured).

## Symptom
1. KV writes reached the free plan's 1,000 a day on 8, 9 and 10 December. Writes after the cap fail, so clicks late in those days may not have been stored (**unverified** how many).
2. 345 of 448 links in KV showed 1 or 2 clicks that no viewer made.

## Cause
- **Writes per hit.** A counted click cost 4 writes (`clicks:`, `daily:`, `hits`, `hits:ok`); a filtered hit cost 2 (`bots:`, `hits`). On 9 December: about 260 counted clicks (about 1,040 writes), about 100 filtered hits (about 200) and about 47 `/add` calls (about 140). Most of that was logging, not counting.
- **Link checking during rollout batches.** At 00:30 UTC on 10 December, from 8 seconds after the batch's first `/add` until 14 seconds after its last, every link on the 10 videos in the batch was opened twice: once with Referer `www.youtube.com`, once with Referer `onezine.studio`. Windows Chrome user agents, residential ISPs, `Accept: text/html`: they passed every filter (user agent, Accept, datacentre ASN, live check, since the videos were already public). Each check was counted, and cost 4 writes, which fed problem 1.

## Fix
v31:
- No KV writes for anything that isn't a counted click. The hit log moved to Workers Logs (`decisions/0004-hit-log-in-workers-logs.md`). A counted click now costs 2 writes (plus `first:` once per link).
- Hits with a Referer on our own domains are not counted (`own-site referer`).
- `/add` stamps `added:{videoId}`; clicks on that video's links within 3 minutes are not counted (`within 3 min of link creation`).

Expected writes for a day like 9 December after v31: about 520 for clicks (fewer, with link checks gone) + 0 for filtered hits + about 94 for `/add`. **Unverified** until a full day runs on v31.

## Verification
Local, `test/v31-kv-writes.sh` (25 checks): crawler and non-HTML hits create no keys; a browser hit with Referer YouTube creates exactly `clicks:`, `daily:`, `first:`; Referers on onezine.studio, go.petrgardian.com and project.petrgardian.com don't count and write nothing; a click right after `POST /add` doesn't count, one 200 seconds after does; a named link still counts; `/hits` returns 200 with the frozen log. Production: see the worklog for 10 December 2026.

## Still possible
- A checker that waits more than 3 minutes and sends a non-own-site Referer would still count.
- Any `POST /add` for a video, including a re-submit to repair a link, mutes that video's real clicks for 3 minutes.

## How to spot it next time
In Workers Logs, `event = hit` lines for many slugs of one video within seconds of each other, right after `/add`. KV write usage: Cloudflare → Storage & Databases → KV → Metrics.
