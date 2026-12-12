# Operations

## Deploy

Push to `main`. The GitHub Action `.github/workflows/deploy.yml`:

1. `node --check worker.js`
2. `cloudflare/wrangler-action@v4` → `wrangler deploy` using `wrangler.toml`, Wrangler pinned to 3.90.0 (`actions/checkout@v7` before it; both run on Node.js 24 since 9 December 2026)
3. `curl -fsS https://go.onezine.studio/health`

`/health` answers `ok` on any version, so to prove a deploy happened check the Action run on GitHub **and** Cloudflare → Worker → Deployments (newest entry source `wrangler`, at the push time).

First pipeline deploy: run #1 for commit `6a65bc8`, 9 December 2026 03:51 UTC. All bindings and both custom domains survived it.

## Rollback

- `git revert <commit>` and push (preferred: history stays honest), or
- Cloudflare dashboard → Workers → `link-tracker` → Deployments → roll back. If you do this, follow up with a revert in git so the next push doesn't redeploy the bad version.

## Credentials

| Credential | Lives in | Notes |
|---|---|---|
| Cloudflare API token "link-tracker GitHub deploy" | GitHub secret `CLOUDFLARE_API_TOKEN` | Edit Cloudflare Workers template; zones onezine.studio and petrgardian.com; account-scoped. No expiry. Rotate by creating a new one and replacing the secret |
| Cloudflare account ID | GitHub secret `CLOUDFLARE_ACCOUNT_ID` | Not sensitive; an identifier |
| GitHub push from the Mac | macOS Keychain (fine-grained PAT) | One token covers every repo Claude Code pushes to; needs Contents + Workflows read/write. New repo → add it to the token. Expired token → regenerate, then `printf "protocol=https\nhost=github.com\n\n" \| git credential-osxkeychain erase` and push once |
| Worker secrets | Cloudflare dashboard only | Never in git, never in docs |

## Config not in git

`wrangler.toml` has `keep_vars = true`. Plain-text vars stay in the Cloudflare dashboard so `EXCLUDE_EMAILS` (email addresses) never enters the repo. To change a var, change it in the dashboard; deploys won't overwrite it. To add a new var the code needs, add it in the dashboard **before** pushing the code that reads it.

## Local testing

`npx wrangler dev` runs the Worker locally with a throwaway local KV. Seed what a test needs; never point local runs at production KV. Keep test scripts in `test/` so they can be rerun.

Tests (run from the repo root, each takes about a minute, prints `ok`/`FAIL` per check and exits non-zero on any failure):

```
test/v28-index-repair.sh         # re-submitting restores a link missing from the index; no -2 duplicates
test/v29-label-suggestions.sh    # Label suggestions per destination, plus /add and v28 regressions
test/v30-label-combobox.sh       # the Label dropdown: destination switch, keys, ×, ARIA, Other…
test/v31-kv-writes.sh            # KV writes per hit, own-site referer, 3-minute quiet period after /add, /hits
```

- `test/_dev.sh` holds the shared helpers: a temp folder for local KV, `wrangler dev` on port 8799 (override with `PORT=`), `DASHBOARD_KEY=testkey`, and `DESTINATIONS` set to OneZine and Project Finder. The temp folder is deleted when every check passes and kept (path printed in the log) when one fails.
- `_dev.sh` also has `keys` (list every local KV key) and `DEV_VARS` (extra `--var` flags for `wrangler dev`, set before `start_dev`). The v31 test seeds `live:` for its fake video IDs, since the real oEmbed check would call them not public.
- `_dev.sh` also has the form tests' shared seed (`seed_both`: links for OneZine and Project Finder) and jsdom helpers.
- The v29 and v30 tests run the dashboard page's own script in jsdom (`test/v29-form.cjs`, `test/v30-form.cjs`) to drive the Label dropdown. jsdom checks behaviour, not looks: styling is checked by eye on the dashboard. jsdom is installed into the temp folder on each run, so it needs network access; nothing is added to the repo.
- Creating a link makes one YouTube oEmbed request for the (fake) video ID; that's expected.

## Hit logs (since v31)

Every `/v/` request logs one JSON line to Workers Logs: Cloudflare dashboard → Workers → `link-tracker` → Logs (observability is on in `wrangler.toml`, `head_sampling_rate = 1`). Filter on `event = hit`; fields are slug, ok, reason, asn, org, country, ua, accept, ref, sec-fetch-site. Free plan: 200,000 events a day, kept 3 days. Nothing is written to KV for this any more; `/hits` shows the logs as they were frozen at v31. See `decisions/0004-hit-log-in-workers-logs.md`.

## Checking a link without counting a click

`curl -sI https://go.onezine.studio/v/{slug}` — a non-HTML request is classed as a bot and writes nothing to KV. Opening a link from one of our own pages (Referer on onezine.studio or petrgardian.com) or within 3 minutes of `POST /add` for its video doesn't count either (v31). Note the reverse: any `POST /add` for a video, including a re-submit to check or repair a link, mutes that video's clicks for the next 3 minutes. An unknown slug also redirects (to `FALLBACK_URL`), so a redirect alone doesn't prove a link exists. To check registration, `POST /add` with the same video, destination and label: `existing: true` means it exists (and since v28, it's put back on the dashboard if missing).

## One-off data jobs on production KV

Scripts in `scripts/`, their input, backups and progress files in `data/` (see `data/README.md`). They run from the Mac through Wrangler (`npx wrangler kv ... --remote --namespace-id 398ce8bed4514b59aa322cec8f17c51a`), after checking `npx wrangler whoami` shows the account. The live Worker shares KV's free daily limits (1,000 writes, 1,000 deletes, 1,000 lists, per UTC day), so a job takes a per-run budget and resumes from its progress file across days. KV reads can lag a change by up to 60 seconds, so re-read after a minute when verifying. First used for the 12–13 December 2026 click corrections (`incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md`, Aftermath).

## Housekeeping

- Node.js 20 deprecation warning (seen on run #1) cleared on 9 December 2026: `actions/checkout@v7`, `cloudflare/wrangler-action@v4`. wrangler-action v4 defaults to Wrangler 4, so Wrangler is pinned to 3.90.0 to keep the deploy as it was. **Unverified:** that 3.90.0 is what v3 of the action installed; the Action log prints the Wrangler version. Moving to Wrangler 4 is a separate change (local tests already run on Wrangler 4).
- Test data in production KV has to be deleted by hand.
