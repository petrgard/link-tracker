# Docs

| File | What it holds |
|---|---|
| `architecture.md` | How the live tracker works now: request flow, endpoints, KV keys, filtering, attribution |
| `operations.md` | Deploying, rolling back, credentials, local testing, Cloudflare and GitHub setup |
| `CHANGELOG.md` | Every version of `worker.js`, newest first |
| `worklog/YYYY-MM.md` | Dated session log: what was done, verified, left open |
| `decisions/` | Numbered decision records: the choice, the alternatives, why |
| `incidents/` | Production problems: symptom, cause, fix, prevention |
| `product/` | ViewToClick: the product plan and lessons carried over from running the tracker |

Source of truth order when they disagree: the code in `worker.js` → `architecture.md` → anything older (including the v24 handoff in the claude.ai "Link tracker" project, which predates v25–v28).
