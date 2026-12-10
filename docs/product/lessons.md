# Lessons for ViewToClick

What running the single-tenant tracker has taught us that the product must account for. Newest first. Each line: the lesson, the evidence, what it means for the product.

- **Don't write storage for traffic you don't count.** 8–10 Dec 2026: the tracker hit KV's free 1,000 writes a day because every hit, counted or not, wrote a log entry and a bot counter (4 writes per click, 2 per filtered hit). v31 moved the hit log to Workers Logs. → Per-request diagnostics go to logs, not the database; a counted click is the only per-request write.
- **Link checks must not look like clicks.** 10 Dec 2026: every link in a rollout batch was opened twice within seconds of creation, from residential Windows Chrome with Referer YouTube or our own site, passing every filter; 345 of 448 links showed 1–2 clicks no viewer made (`incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md`). → The product needs a quiet period after link creation, an own-site Referer rule, and a sanctioned "check this link" action that never counts.
- **A link must not be able to exist and be invisible.** 9 Dec 2026: two links existed in KV but were missing from the dashboard's `index` after a read-modify-write race (`incidents/2026-12-09-links-missing-from-dashboard.md`). → In D1 a link is a row and the dashboard queries rows; there is no separate list to drift. Don't reintroduce a hand-maintained index.
- **Don't share storage between products.** The tracker's KV is also written by the main OneZine Worker (preview counter), so a key change in one can break the other. → ViewToClick owns its D1 and KV outright; conversions from other systems arrive through the public snippet or API only.
- **Unknown slugs should not silently redirect.** The fallback made unregistered links look like they worked while counting nothing. → Show a clear "link not found" (or redirect and log as a distinct verdict the dashboard surfaces).
- **"Already exists" must be idempotent and self-healing.** Re-submitting a link should always leave it in a correct, visible state. → Create-link is an upsert.
- **Docs drift from deployed code fast.** The v24 handoff was three versions behind within a week of pasting deploys. → Deploys only from git; version visible on the dashboard.
- **Health checks don't prove versions.** `/health` answered `ok` for any version. → `/health` returns the deployed version / commit.
- **Counters lose clicks under concurrency** (KV `bump()` read-modify-write). → Clicks are `INSERT`s (already in the plan).
- **Bot traffic dominates.** Roughly 56 of 60 logged requests were automated (October). Publish gate caught pre-publish phantom clicks network filtering missed. → Both filters are core, not extras.
