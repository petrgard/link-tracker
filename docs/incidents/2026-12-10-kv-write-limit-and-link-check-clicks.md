# KV write limit hit; link checks counted as clicks — 8 to 10 December 2026

**Status:** fixed in v31 (10 December 2026). Inflated counts in KV: corrected in two runs on 12 and 13 December 2026, see Aftermath (run 2 pending as of 12 December).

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

## Aftermath — removing the link-check clicks (12–13 December 2026)

**What was removed.** `data/corrections-2026-12-10.json`: 484 clicks on 359 links, per link per UTC day, 1–10 December 2026 only. It was built on 10 December from Cloudflare zone analytics (its `method` field says how hits were flagged); its raw text source had already been deleted when this job started. The 345 of 448 links above was the first estimate; the file is the final list.

**The rule** (`scripts/apply-click-corrections.mjs`), on values re-read just before each link was changed:
- `daily[day] -= min(daily[day], remove[day])` for the days in the file only; days that reach 0 are dropped.
- `clicks = max(0, clicks - total removed)`.
- If clicks reaches 0, `clicks:`, `daily:` and `first:` are deleted (no zeros written; the dashboard treats missing keys as 0, and the next real click stamps `first:` again).
- Otherwise `daily:` and `clicks:` are rewritten, and `first:` moves to the earliest remaining day only if it was 1 December or later and that day is gone.
- No other key was touched (`slug:`, `index`, `title:`, `meta:`, `prev:`, `added:`, `conv:`, `rev:`, `signup:` …). **Nothing before 1 December was changed**, and no day after 10 December, so real clicks since then are kept.

**Runs.** KV's free plan allows 1,000 deletes and 1,000 writes per UTC day, shared with the live Worker, so the job ran in two budgets.
- Run 1, 12 December 2026, 03:05 UTC, budget 850 deletes / 60 writes: 294 links, 395 clicks removed, 849 deletes, 27 writes. All 11 links that keep clicks went first: `cXmD9TIsMuI` 408 → 406, `~pin` 54 → 52, `~project` 53 → 52, `~projectpin` 10 → 8; `QUH9klG6CZE` and its three named links, `JwEhELXwba0~projectpin`, `_Qc1WGUQD7A~pin`, `rz7H4DxifAA~pin` each lost 1–2. Then 283 links went to zero. 65 links (up to 89 clicks) left.
- Run 2, after 00:00 UTC on 13 December, budget 400 deletes / 60 writes: the 65 links left. **Not yet run.**

**Verified.** Before changing anything: the file's 359 links and 484 clicks matched its `expect`, all days were in 1–10 December, `wrangler whoami` showed the account, and a dry run planned exactly 11 links keeping clicks. The script was first tested against a seeded local KV (keep, zero, nothing-to-remove, `first:` before December, budget stop and resume, an interrupted batch, real clicks after the change, a deliberate mismatch). After run 1 the built-in check (10 changed links plus the 4 `cXmD9TIsMuI` links) flagged 2 links that still showed their old values; they had been deleted about 10 seconds earlier, and re-read a minute later both were gone (KV's read cache, up to 60 seconds). The script now waits 65 seconds before verifying. Then all 294 changed links were re-read (`--verify-only --verify-all`) and all matched: window days exactly as intended, `first:` as intended, and any extra clicks matched by extra daily counts after the window.

**How to restore** from `data/backup-before-corrections-2026-12-10.json` (`values` maps each `clicks:`/`daily:`/`first:` key to its string as read at 03:04 UTC on 12 December, `null` = didn't exist). For chosen links, put back the non-null values:

```
node -e 'const b=require("./data/backup-before-corrections-2026-12-10.json").values;
const slugs=process.argv.slice(1);
console.log(JSON.stringify(Object.entries(b).filter(([k,v])=>v!==null&&slugs.includes(k.slice(k.indexOf(":")+1))).map(([key,value])=>({key,value}))))' SLUG1 SLUG2 > /tmp/restore.json
npx wrangler kv bulk put /tmp/restore.json --remote --namespace-id 398ce8bed4514b59aa322cec8f17c51a
```

This overwrites any real click since 12 December on those links (check the progress file's `before` and the live values first) and costs one write per key against the daily 1,000. Restoring all 359 links is about 1,050 writes, so more than a day.

