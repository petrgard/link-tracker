# 0004 — Hit log moved from KV to Workers Logs

**Date:** 10 December 2026 · **Status:** accepted (v31)

## Context
Up to v30 every `/v/` request appended to the `hits` KV key (and counted ones to `hits:ok` too), and every filtered hit bumped `bots:{slug}`. That was 2 of the 4 writes per counted click and both writes per filtered hit. The free plan allows 1,000 KV writes a day and the tracker hit it on 8, 9 and 10 December 2026 (see `incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md`). Observability was already on with `head_sampling_rate = 1`.

## Options
1. Keep the KV logs, move to the paid Workers plan (1 million writes a month included).
2. Keep the KV logs but sample them (e.g. log 1 hit in 10).
3. Log one JSON line per request with `console.log` and read it in Workers Logs; stop writing `hits`, `hits:ok` and `bots:`.
4. Write the log to another store (D1, Analytics Engine).

## Decision
Option 3. It removes all writes for uncounted traffic at no cost, keeps every request (not a sample), and carries more fields than the old log (`sec-fetch-site`, full Referer). Workers Logs on the free plan holds 200,000 events a day for 3 days, far above our traffic. Option 4 is the right shape for ViewToClick but is a bigger change than the deadline allowed.

`bots:{slug}` was dropped rather than kept: nothing displayed it (the dashboard's Previews column is `prev:`, written by onezine-worker), so the dashboard needed no change. The old keys are left in KV, frozen; `/hits` still shows them under a note pointing to Workers Logs.

## Consequences
- Hit history older than 3 days is gone; investigating a phantom click has to happen within 3 days, or the logs need exporting (Logpush is paid).
- No per-link filtered-hit count any more. Counting reasons now means querying Workers Logs.
- Reading logs needs the Cloudflare dashboard (or API) rather than the tracker's own `/hits` page.
