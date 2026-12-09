# Architecture

Current as of **v30 (9 December 2026)**. Carried over from the v24 handoff (1 December 2026) and updated where v25–v30 are known to differ. Sections marked **unverified** should be checked against `worker.js` and corrected.

## Shape

- One Cloudflare Worker, `link-tracker`, ES module, single file, no dependencies.
- Served on two custom domains: `go.onezine.studio` and `go.petrgardian.com`. Allowed hosts are in the `LINK_HOSTS` var. Each link is served on the hostname matching its destination's brand.
- Storage: Workers KV only (`TRACK_KV`, namespace `link-tracker-data`).
- **Shared with the main OneZine Worker** (`onezine-worker`): it binds the same namespace as `TRACK_KV` (verified in Cloudflare, 9 December 2026) and its `/api/submit-zine` writes the preview counter there. `onezine-worker-shadow` and `petrgardian` have no KV bindings. Any change to KV key names or formats must be checked against that Worker too.
- External: YouTube Data API v3 (titles, publish dates, durations, view counts), Stripe webhook, and a signup reporter in the finder site's own Worker (`finder-worker-snippet.js`, not in this repo).

## Config (Cloudflare dashboard, not in git)

| Name | Type | Purpose |
|---|---|---|
| `COOKIE_DOMAIN` | var | Attribution cookie domain (`.onezine.studio`) |
| `DESTINATIONS` | var | Dashboard dropdown, `Name=URL,Name=URL` |
| `EXCLUDE_EMAILS` | var | Petr's own Stripe test purchases, excluded from sales |
| `FALLBACK_URL` | var | Where unknown slugs redirect (`https://onezine.studio`) |
| `LINK_HOSTS` | var | Hostnames the Worker serves links on |
| `DASHBOARD_KEY` | secret | Auth for dashboard pages and `/add` |
| `EVENT_KEY` | secret | Auth for `/event` from the finder Worker |
| `STRIPE_WEBHOOK_SECRET` | secret | Stripe signature check |
| `YT_API_KEY` | secret | YouTube Data API |

## Link format

```
https://{host}/v/{videoId}            first link on a video
https://{host}/v/{videoId}~{label}    each additional link (label from the form, or the destination name)
```

## Create form (dashboard)

- Fields: YouTube link or name, Destination (dropdown from `DESTINATIONS`, plus "Other…" for a one-off URL), Label (optional free text), Create link. Submits to `POST /add`.
- Blank label: the first link on a video gets the bare video ID; another destination on the same video gets that destination's host label (e.g. `project` for Project Finder). A typed label (e.g. `pin`) makes a separate link for another placement.
- Label suggestions (v29 data, v30 dropdown): the Label box suggests labels already used on links to the selected destination (matched by URL, trailing slash ignored), most used first, alphabetical on ties. The label a blank box would produce is left out. Built in `labelSuggestions()` from the links the dashboard has already loaded, so it costs no KV reads; each destination's list travels as `data-labels` on its `<option>` (with its default label in `data-default`). A label typed and created in the form joins its destination's list straight away; otherwise new labels appear on the next page load.
- The dropdown (v30) is drawn by the page's own script (`#label-list`, no library), styled like the other inputs. Focus or click opens it with the full list; typing filters it, with a "New label" hint when nothing matches; arrows move, Enter or click picks (Enter on a pick doesn't submit the form), Escape or a click outside closes; a × button clears the box. "Other…" shows nothing. Changing destination clears a label the new destination doesn't use and keeps one used on both. ARIA: `combobox` input, `listbox`/`option` list, `aria-expanded`, `aria-activedescendant`.

Unknown slugs redirect to `FALLBACK_URL` with no error, so a mistyped or unregistered link looks like it works but counts nothing. Query strings are dropped: neither recorded nor forwarded (confirmed live 1 December 2026).

## Endpoints

| Endpoint | Purpose | Auth |
|---|---|---|
| `GET /v/{slug}` | Redirect and count | none |
| `GET /dashboard?key=` | Dashboard; one row per video, links folded underneath (v27) | `DASHBOARD_KEY` |
| `POST /add` | Create a link. JSON `{key, url, destination, label}` → `{ok, existing, link, slug, label, destination}` | `DASHBOARD_KEY` in body |
| `POST /event` | Signup from the finder Worker (email arrives hashed; 30-day dedupe) | `X-Event-Key` |
| `POST /stripe` | Stripe webhook | Stripe signature |
| `GET /hits?key=` | Last 60 requests, diagnostic | `DASHBOARD_KEY` |
| `GET /health` | Returns `ok` | none |

## KV keys

| Key | Holds |
|---|---|
| `slug:{slug}` | Destination (and label) for one link |
| `index` | The list of slugs the dashboard shows. Updated read-modify-write by `addToIndex` |
| `clicks:{slug}` | All-time click count |
| `daily:{slug}` | Daily history, capped rows |
| `first:{slug}` | Date of first counted click |
| `bots:{slug}` | Filtered-hit count |
| `signup:{slug}`, `conv:{slug}`, `rev:{slug}` | Signups, sales, revenue by currency |
| `hits`, `hits:ok` | Rolling request logs (60 entries) |
| video data | One consolidated key per video (since v19) — **unverified** exact name |

## Click path

1. Look up `slug:{slug}`; unknown → 302 to `FALLBACK_URL`.
2. Classify: datacentre ASN, crawler user agent or non-HTML `Accept` → counted as bot, not click. Video not yet public → not counted.
3. 302 to the destination with a 90-day `oz_vref` attribution cookie on `.onezine.studio`.
4. Counters updated after the response (`waitUntil`).

## Known weaknesses

- **Lost counts:** KV has no atomic increment; two simultaneous clicks can lose one.
- **Index race:** two links created within seconds can overwrite each other's `index` update, so a link exists but isn't on the dashboard. Since v28 re-submitting the link from the dashboard restores it. See `incidents/2026-12-09-links-missing-from-dashboard.md`.
- **Silent fallback:** unregistered slugs redirect instead of erroring.
- **Short logs:** 60 entries.
- **Shared YouTube quota:** 10,000 units/day.
