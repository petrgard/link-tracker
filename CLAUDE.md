# Link tracker

Petr's single-tenant YouTube link tracker: one Cloudflare Worker (`worker.js`, plain JS ES module, no build step, no dependencies) that redirects tracked links, counts clicks, credits Stripe sales and finder signups to videos, and serves a dashboard.

- Live hosts: `go.onezine.studio`, `go.petrgardian.com` (custom domains on the Worker)
- Cloudflare account: `925db40ae4f7ede5300b1187c435fd80`, Worker name `link-tracker`
- Storage: Workers KV, binding `TRACK_KV`, namespace `link-tracker-data` (`398ce8bed4514b59aa322cec8f17c51a`)
- GitHub: `petrgard/link-tracker` (private)
- Design notes: the "Link tracker" claude.ai project has `tracker-v24-handoff.md` (written for v24; live code is v27, so trust the code over the doc)

## How changes ship

Edit → commit → push to `main` → GitHub Action (`.github/workflows/deploy.yml`) runs `node --check`, `wrangler deploy`, then hits `/health`.

- **Never commit secrets or emails.** Plain vars (`COOKIE_DOMAIN`, `DESTINATIONS`, `EXCLUDE_EMAILS`, `FALLBACK_URL`, `LINK_HOSTS`) live in the Cloudflare dashboard; `keep_vars = true` in `wrangler.toml` preserves them. Secrets (`DASHBOARD_KEY`, `EVENT_KEY`, `STRIPE_WEBHOOK_SECRET`, `YT_API_KEY`) are never touched by deploy.
- Bump the version note at the top of `worker.js` on every behavioural change.
- Test locally before pushing where possible: `npx wrangler dev` (uses a local KV, not production data). Don't run `wrangler deploy` from the Mac; let the Action do it.
- Rollback: `git revert` the bad commit and push, or Cloudflare dashboard → Worker → Deployments.
- KV limits matter (free tier daily list cap, 1,000 KV operations per request). Don't add per-click or per-link list operations.

## First session checklist (9 December 2026)

1. **Get the live code in.** `worker.js` should be in `~/Downloads` (downloaded from Cloudflare). Move it here unchanged. If it isn't there, fetch it with an API token:
   `curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/accounts/925db40ae4f7ede5300b1187c435fd80/workers/scripts/link-tracker/content/v2 -o worker.js`
   and check it starts with the `v27 (2 December 2026)` header comment (strip any multipart wrapper).
2. Move `deploy.yml` → `.github/workflows/deploy.yml` (it couldn't be written there directly).
3. `git init -b main`, add remote `git@github.com:petrgard/link-tracker.git` (or https), commit everything as **"v27 as deployed, 2 Dec 2026"**, push. This is the rollback point. The Action will fail on this push if the GitHub secrets aren't set yet; that's fine.
4. Petr adds repo secrets `CLOUDFLARE_API_TOKEN` (Cloudflare "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID` = `925db40ae4f7ede5300b1187c435fd80`. Re-run the workflow; it should deploy v27 unchanged and pass `/health`.
5. Then do the fix below as v28.

## Fix to make: links missing from the dashboard (v28)

**Symptom (9 Dec 2026):** video `cXmD9TIsMuI` ("I Built a Zine Printing System and Now I Can't Stop") shows 2 links on the dashboard, but `cXmD9TIsMuI~pin` (→ onezine.studio) and `cXmD9TIsMuI~projectpin` (→ project.petrgardian.com) exist: `POST /add` returns `{"ok":true,"existing":true,...}` for both, and the links redirect correctly.

**Diagnosis:** the dashboard lists links from the `index` KV key, which is updated by read-modify-write. KV is eventually consistent (up to ~60 s), so two creates close together can overwrite each other's index update, leaving a `slug:{slug}` key with no index entry. Every later `/add` sees the slug exists and returns `existing: true` without touching the index, so the link can never be repaired from the UI. Confirm this reading against the code before changing anything.

**Fix:**
- In the `/add` path that returns `existing: true`, make sure the slug is in the index and add it if not.
- Optionally add a protected repair route (behind `DASHBOARD_KEY`) that re-adds missing slugs, but don't use KV `list` on every request.
- Verify after deploy: re-submit both links for `cXmD9TIsMuI` from the dashboard (labels `pin` and `projectpin`), and the video should show 4 links. Clicks already counted on those slugs should appear.
- Don't open tracked links in a normal browser to test: that counts a click once a video is public. Use `curl -sI` (non-HTML requests aren't counted).
