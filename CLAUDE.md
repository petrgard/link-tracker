# Link tracker

Petr's single-tenant YouTube link tracker: one Cloudflare Worker (`worker.js`, plain JS ES module, no build step, no dependencies) that redirects tracked links, counts clicks, credits Stripe sales and finder signups to videos, and serves a dashboard.

It is the working prototype for **ViewToClick**, a planned multi-tenant product (`docs/product/`). Work here is done and documented with that in mind: what we learn running the tracker is the evidence the product is built on.

- Live hosts: `go.onezine.studio`, `go.petrgardian.com` (custom domains on the Worker)
- Cloudflare account: `925db40ae4f7ede5300b1187c435fd80`, Worker name `link-tracker`
- Storage: Workers KV, binding `TRACK_KV`, namespace `link-tracker-data` (`398ce8bed4514b59aa322cec8f17c51a`)
- GitHub: `petrgard/link-tracker` (private)

## Start of every session

1. Read `docs/README.md`, then the latest entry in `docs/worklog/`.
2. Check `git status` and `git log --oneline -5`; don't build on uncommitted work you didn't write without asking.

## How changes ship

Edit → test locally → commit → push to `main` → GitHub Action (`.github/workflows/deploy.yml`) runs `node --check`, `wrangler deploy`, then hits `/health`. Pushing to `main` **is** a production deploy.

- **Never commit secrets or emails.** Plain vars (`COOKIE_DOMAIN`, `DESTINATIONS`, `EXCLUDE_EMAILS`, `FALLBACK_URL`, `LINK_HOSTS`) live in the Cloudflare dashboard; `keep_vars = true` preserves them. Secrets (`DASHBOARD_KEY`, `EVENT_KEY`, `STRIPE_WEBHOOK_SECRET`, `YT_API_KEY`) are never touched by deploy.
- Test with `npx wrangler dev` (local KV, not production data). Don't run `wrangler deploy` from the Mac; the Action deploys.
- Never open tracked links in a normal browser to test: once a video is public that counts a click. Use `curl -sI` (non-HTML requests aren't counted).
- `/health` returns `ok` for any version, so it doesn't prove a deploy happened. Confirm with the Action run and Cloudflare's deployment list (newest should be source `wrangler` at the push time).
- KV limits matter (free-tier daily list cap, 1,000 KV operations per request). No per-click or per-request `list` calls.
- Rollback: `git revert` the bad commit and push, or Cloudflare dashboard → Worker → Deployments.

Details: `docs/operations.md`.

## Documentation rules

Documentation is part of the change, not a follow-up. A change isn't done until the docs below are updated **in the same commit**.

| When | Update |
|---|---|
| Every working session (even if nothing shipped) | Add a dated entry to `docs/worklog/YYYY-MM.md` |
| Any behavioural change to `worker.js` | Bump the version note at the top of `worker.js` **and** add the version to `docs/CHANGELOG.md` |
| Data model, endpoints, KV keys, request flow change | `docs/architecture.md` |
| Deploy, config, credentials, tooling change | `docs/operations.md` |
| A choice between real alternatives that someone could later question | New file in `docs/decisions/` (next number) |
| Something broke or misbehaved in production | New file in `docs/incidents/` |
| Anything learned that matters for the multi-tenant product | A line in `docs/product/lessons.md` |

Style: plain English, short. Write for Petr and for a future Claude session that has never seen this chat. State what was verified and how; mark anything unverified as **unverified**. Dates as `9 December 2026`. No secrets, tokens, emails or dashboard keys anywhere in docs.

Worklog entry shape:

```
## 9 December 2026 — <one-line summary>
- What changed (commits)
- What was verified, and how
- Open items / next step
```
