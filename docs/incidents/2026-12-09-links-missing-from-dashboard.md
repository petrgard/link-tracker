# Links missing from the dashboard — 9 December 2026

**Status:** resolved 9 December 2026. v28 deployed; after re-submitting the two links, the video shows all 4 links with their earlier clicks.

## Symptom
Video `cXmD9TIsMuI` ("I Built a Zine Printing System and Now I Can't Stop") showed 2 links on the dashboard. Its pinned comment carried two more, `go.onezine.studio/v/cXmD9TIsMuI~pin` and `go.petrgardian.com/v/cXmD9TIsMuI~projectpin`, which redirected correctly. Pressing Create link again for them changed nothing.

## Cause
- Both links existed: `POST /add` returned `existing: true` for each.
- The dashboard lists slugs from the `index` KV key, which `addToIndex` updates read-modify-write. KV is eventually consistent (up to about a minute), so two links created close together can each read the old list and the second write wipes the first addition. Links were being created twice in quick succession that day (once by Claude, once by Petr).
- Re-submitting returned `existing: true` without touching `index`, so the dashboard had no way to repair it.
- v26's `reconcileIndex` repairs the index only once, so later drop-outs stayed missing.

## Impact
Clicks on those links were counted under their own slugs the whole time, just not shown: they appeared with their earlier counts once the links were back in the index (verified 9 December 2026 on the dashboard). Nothing redirected to the wrong place.

## Fix
v28 (`ee05598`): the `existing: true` paths in `/add` call `addToIndex`, which is a no-op when the slug is already listed. Re-submitting a link from the dashboard now restores it. An unlabelled re-submit also finds a dropped-out link by its slug instead of creating a `~b-2` duplicate.

## Verification
- Local: `wrangler dev` with a seeded local KV where `~pin`, `~projectpin` and `~b` existed but were missing from `index`. Re-submitting each restored it without creating anything new; new link creation still worked.
- Production: v28 pushed; `/health` returned `ok` on both hosts. Petr re-submitted `pin` (→ onezine.studio) and `projectpin` (→ project.petrgardian.com) for `cXmD9TIsMuI` on the dashboard; the video then showed 4 links with their earlier clicks.

## Still possible
The race itself remains in KV. Any link that drops out can now be fixed by re-submitting it. The product design (D1, a link is a row) removes the race entirely; see `product/lessons.md`.

## How to spot it next time
A video showing fewer links than its description/comment carries. Check with `POST /add` for the missing one: `existing: true` means it's this problem, and the re-submit itself fixes it.
