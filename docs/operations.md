# Operations

## Deploy

Push to `main`. The GitHub Action `.github/workflows/deploy.yml`:

1. `node --check worker.js`
2. `cloudflare/wrangler-action@v3` → `wrangler deploy` using `wrangler.toml`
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

`npx wrangler dev` runs the Worker locally with a throwaway local KV. Seed what a test needs; never point local runs at production KV. Keep test scripts in the repo (e.g. `test/`) rather than temp folders so they can be rerun.

## Checking a link without counting a click

`curl -sI https://go.onezine.studio/v/{slug}` — a non-HTML request is classed as a bot. An unknown slug also redirects (to `FALLBACK_URL`), so a redirect alone doesn't prove a link exists. To check registration, `POST /add` with the same video, destination and label: `existing: true` means it exists (and since v28, it's put back on the dashboard if missing).

## Housekeeping

- GitHub warned on run #1 that Node.js 20 is being retired for some actions. Bump `actions/checkout` / `wrangler-action` versions when convenient.
- Test data in production KV has to be deleted by hand.
