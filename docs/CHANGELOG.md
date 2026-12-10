# Changelog

Newest first. v9–v24 reconstructed from the October build chat. v26–v28 are from the history comment at the top of `worker.js`; v25 from a code comment elsewhere in it (the header doesn't cover v25, and nothing else records it).

## v31 — 10 December 2026
Cuts KV writes (the free plan's 1,000 a day was hit on 8, 9 and 10 December) and stops link checks counting as clicks. See `incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md` and `decisions/0004-hit-log-in-workers-logs.md`.
- Hits that don't count write nothing to KV. The `bots:{slug}` bump and the `hits` / `hits:ok` log writes are gone. Instead each `/v/` request (unknown slugs included) logs one JSON line, `event: "hit"`, with slug, ok, reason, asn, org, country, ua, accept, ref and sec-fetch-site, to Workers Logs.
- A counted click writes `clicks:` and `daily:`, plus `first:` once per link. Was 4 writes (clicks, daily, hits, hits:ok); a filtered hit was 2, now 0.
- New rule, "own-site referer": a hit whose Referer host is or ends with one of our own domains isn't counted. The domains come from `LINK_HOSTS` and the host the link was served on, each minus its first label (`go.onezine.studio` → `onezine.studio`). YouTube, Google, Instagram, Facebook and workers.dev can never be own domains.
- New rule, "within 3 min of link creation": `POST /add` for a YouTube video (new or existing link) writes `added:{videoId}` = time in ms, 5-minute TTL. A click on that video's links less than 3 minutes later isn't counted. Named links skip this rule. Costs one write per `/add` and one read per click.
- Both rules only look at hits that would otherwise count. The live check, the `added:` read and the `clicks:` / `daily:` reads now run in one `Promise.all`.
- `/hits` is read-only and shows the old logs frozen, under a note saying logging moved to Workers Logs.
- The dashboard never displayed `bots:` (its Previews column is `prev:`, written by onezine-worker), so no dashboard change.
- Existing inflated counts in KV are not corrected here.

## v30 — 9 December 2026
- The Label suggestions are a dropdown drawn by the page, in the dashboard's own font, colours, border and radius, replacing v29's `<datalist>` (which Chrome drew as a black system box). The dashboard has no dark mode, so there is only the light style.
- Opens on focus or click showing the selected destination's full list, most used first. Filters as you type; when nothing matches it shows a quiet "New label" hint instead of disappearing. Click or Enter picks, arrow keys move, Escape or a click outside closes. A × button clears the box. Nothing for "Other…".
- Changing destination clears a label the new destination doesn't use (a leftover `projectpin` used to filter OneZine's list down to nothing); a label used on both stays.
- Accessible as a combobox: `role="combobox"` on the input (which keeps its `<label>`), `listbox`/`option` on the list, `aria-expanded` and `aria-activedescendant`.
- Same data and rules as v29: built from links already loaded, no new keys or reads, default labels left out, `/add` unchanged.

## v29 — 9 December 2026
- The create form's Label box suggests labels already used on links to the selected destination (`<datalist>`), most used first. The label a blank box produces for that destination (e.g. `project`) is left out. Switching destination swaps the list; "Other…" shows none. A newly created label joins the list straight away.
- Built from the links the dashboard already loads: no new KV keys, no list calls, no extra reads.
- Label stays free text and empty by default; blank and typed labels and `/add` behave as in v28.

## v28 — 9 December 2026
First version shipped through git and the GitHub Action.
- Re-submitting an existing link from the dashboard (or `POST /add`) now restores it to the `index` if it had dropped out. Covers labelled and unlabelled links. Costs one extra KV read when already listed, no write.
- Unlabelled re-submits no longer create a duplicate like `~b-2` when the matching link had dropped out of the index; they return the existing link.
- Prompted by: `incidents/2026-12-09-links-missing-from-dashboard.md`.

## v27 — 2 December 2026
Last version deployed by pasting into the Cloudflare dashboard. Otherwise the same as v26.
- Each video's links are folded away by default on the dashboard; click "N links" under a title, or Show links, to open them.

## v26 — 2 December 2026
- The dashboard lists every link again: one entry per video, with its links (description, pinned comment) underneath.
- Removed the 65-link cap. Up to v25 each link cost about 13 separate KV reads against the 1,000-calls-per-request limit, so the dashboard showed only the newest 65 links. Adding pinned-comment links to 31 videos on 1 December pushed every older link off the page, which looked like lost history; the click keys were all still there. Per-link keys are now read with KV bulk reads (up to 100 keys per call, counted as one call).
- The "Recent hits" link works.
- Video data cached in one key, `ytcache` (refreshed every 6 hours); the old per-video `yt:{video_id}` keys are left to expire.
- The dashboard no longer rewrites `index`. Added `reconcileIndex`, a one-time pass that restores slugs missing from `index`, then records that it has run (`migrated:v26`).
- Redirects, `/add`, `/event` and `/stripe` unchanged from v25.

## v25 — date unknown
- A typed label on a video that already has a link creates that exact labelled link, e.g. `pin` for a pinned comment, even when the video already links to the same destination, so two placements of one offer are counted separately. Re-sending the same label returns the existing link; the same label to a different destination is refused.

## v24 — October 2026
Destination dropdown (`DESTINATIONS` var) replaced free-text destination in the create form.

## v23
Each destination's links served from a matching branded hostname (`go.onezine.studio` / `go.petrgardian.com`); cross-domain cookie handoff for the finder removed.

## v22
Several separately tracked links per video via `videoId~label` slugs.

## v21
Multi-site tracking: cross-domain cookie/URL handoff for `project.petrgardian.com`, plus `finder-worker-snippet.js` for the finder's Worker.

## v20
Restored link creation, accidentally deleted in the v19 edit.

## v19
Fix for the 1,000-KV-operations-per-request limit: daily history and YouTube video data consolidated into single keys, bounded rows, backfill.

## v18
Publish gate: clicks before a video is public are not counted.

## v17
Network-level (ASN) filtering of datacentre traffic; `/hits` diagnostic log.

## v16
`EXCLUDE_EMAILS` to drop Petr's own Stripe test purchases.

## v15
Fix for the free-tier daily KV list cap: `index` key replaces prefix listing; consolidated revenue keys; `first:{slug}` stamp.

## v14
Links grouped into YouTube long-form, Shorts and Other, with filterable subtotal cards.

## v13
First click column next to Published. No data migration: first-click dates were already in the daily keys.

## v12
- Published column, from YouTube's publish date.
- Bot filtering: hits with a crawler user agent or a non-HTML `Accept` header are not counted as clicks; they are tallied to `bots:{slug}`.

## v11
Named non-YouTube links (Instagram, Facebook, newsletter).

## v10
Paste-a-YouTube-URL form creates tracking links.

## v1–v9 — late August 2026
Built in the "Replicating RevTrack platform" chat (OneZine project).
- `/v/{videoId}` links; a click sets the `oz_vref` attribution cookie on `.onezine.studio`.
- Stripe webhook at `/stripe` for `checkout.session.completed`: never counts a session twice, keeps revenue per currency.
- Preview counter written by the main OneZine Worker's `/api/submit-zine` into the shared KV.
- Dashboard behind `DASHBOARD_KEY`: titles and thumbnails from YouTube oEmbed, views and CTR from the YouTube Data API, sparklines, sortable columns, "Tracking since".
- Vanity links tried in v4/v5 and reverted. Bulk description updating deferred.
- Known from the start: `bump()` read-modify-write can lose a click under concurrency.
