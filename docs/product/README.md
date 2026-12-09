# ViewToClick

The multi-tenant product this tracker is the prototype for. Name and domain decided (viewtoclick.com, links on vtclink.com); nothing built yet.

- `viewtoclick-plan-r1.md` — full product plan, 17 October 2026: pricing ($19/month), buyer, competitor (RevTrack), D1 + KV architecture, schema sketch, link format, abuse controls, Google OAuth verification path, phases. Copied from the claude.ai "Link tracker" project; this repo copy is now the one to update.
- `lessons.md` — running list of what the live tracker teaches the product. Add to it whenever something here breaks or surprises.

Known inconsistencies in r1, to fix in r2:
- The decisions table puts bulk description update in "Phase 2"; sections 3 and 9 put it in v3 / Phase 3. Phase 3 is correct.
- Section 6 first says to keep the video ID as the default slug, then replaces that with random base62 IDs because of the shared domain. Random IDs are the current rule.

When the plan changes, save it as the next revision (`-r2.md`) rather than editing r1 in place, and note what changed at the top.
