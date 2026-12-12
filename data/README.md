# data/

Production data snapshots for one-off KV jobs. Nothing here is read by the Worker. No secrets or emails.

## Click corrections, December 2026

Removing link-check clicks counted during the rollout batches (`docs/incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md`, section Aftermath, has the rule, the runs and how to restore). Done by `scripts/apply-click-corrections.mjs`.

| File | What it holds |
|---|---|
| `corrections-2026-12-10.json` | The input. `remove` maps slug → {UTC day → clicks to remove}, 1–10 December 2026 only; `expect` is 359 links, 484 clicks (the script stops if the file disagrees); `method` says how hits were flagged from Cloudflare zone analytics. Built 10 December 2026. Its raw text source (`corrections-2026-12-10.txt`) was already deleted when the job started on 12 December. |
| `backup-before-corrections-2026-12-10.json` | `clicks:`, `daily:` and `first:` of all 359 slugs, read from production KV just before the first change (`taken`, 12 December 2026 03:04 UTC). `values` maps key → string; `null` = the key didn't exist. Written once with "fail if exists"; the script never overwrites it. |
| `corrections-progress-2026-12-10.json` | What the script did. `done` has one entry per finished slug: `kind` (`keep` = reduced, `zero` = keys deleted, `nothing` = nothing left to remove), `removed`, the values read just `before` the change and the values `intended`. `pending` is a batch being applied (empty unless a run was interrupted; the next run checks it against KV first). `runs` has each run's budget and totals. Slugs in `done` are skipped on rerun. |
