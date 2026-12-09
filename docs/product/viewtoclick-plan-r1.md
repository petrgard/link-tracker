# ViewToClick — product plan r1

Product: **ViewToClick** · viewtoclick.com
Date: 17 October 2026
Status: name and domain decided, nothing built. Supersedes the rough bullets in chat.
Related: the live single-tenant tracker (v24 at the time; v28 as of 9 December 2026) on `go.onezine.studio`, which is the baseline.

---

## 1. Decisions locked

| Decision | Choice |
|---|---|
| Price | $19/month, single tier |
| Buyer | Small YouTube channels with a lead magnet or a small product. Exactly Petr today. |
| Competitor | RevTrack, $99/mo Essential (caps at 5 offers) and $149/mo Pro |
| Position | Below RevTrack's floor, not cheaper than RevTrack |
| Cloud | Cloudflare only. No AWS. |
| Config store | Workers KV (slug → destination, read on every redirect) |
| Data store | Cloudflare D1 (accounts, links, clicks, conversions) |
| Conversions v1 | A JavaScript snippet on the customer's thank-you page |
| Conversions v2 | Stripe Connect |
| Bulk description update | Phase 2, gated on Google OAuth verification |
| Auth | Magic link by email. No passwords, no auth vendor. |
| Customer links at launch | `vtclink.com/{slug}` — the shared zone, for everyone |
| Custom domains | `go.theirdomain.com` via Cloudflare for SaaS, **deferred to v2** |
| Name | **ViewToClick**, viewtoclick.com. Handles free on YouTube, X, Instagram and GitHub as of 17 October. |

### Why this name

It names the metric the tracker already produces and nobody else reports: clicks
divided by real YouTube views, per video. It is click-first, which matches what
the product predominantly measures, and it extends honestly to the conversion
layer — view to click to sale — without over-promising on money the way a
"paid" or "sold" name would. It also sits outside the RevTrack / RedTrack /
LinkTrackr naming soup entirely.

Defensive registrations worth taking at the same time, all free as of 17 October:
`view2click.com`, `viewtoclickapp.com`, `getviewtoclick.com`.

### Why the shared zone is a separate domain

Customer links do **not** live on `viewtoclick.com`. They live on `vtclink.com`,
registered separately and used for nothing else.

The reason is blast radius. A shared short domain is exactly what phishers want,
and one bad customer can get the hostname flagged by Safe Browsing or a mail
provider. If that hostname were a subdomain of `viewtoclick.com`, the flag could
take the marketing site, the app and transactional email down with it. Keeping
them apart means the worst case is "shared links are degraded", not "the company
is offline". Dub, Bitly and Short.io all separate them for the same reason.

`vtclink.com` was chosen over a shorter `vtc.link`, which was available but
priced above $400/year as a premium three-letter name. Two extra characters buys
the best deliverability of any TLD — no filter blocks `.com` on sight, while
plenty treat newer gTLDs with suspicion — at about $12/year instead. For a
product whose entire job is links that do not get blocked, that is the right
trade.

Nothing is open. The name no longer blocks the landing page or the Cloud project.

---

## 2. Why this buyer, and what it means

RevTrack's calculator defaults to $25,000/month revenue and its testimonials talk
about $220,000 videos. At $99/month the customer must already be earning well. A
channel with 2,000 subscribers, one lead magnet and a $40 product is below their
floor and cannot be served by their sales motion either, because Ed Lawrence sells
through webinar launches and you cannot run a webinar to sell a $19 subscription.

Two consequences that shape the whole build:

- **The conversion that matters is an email signup, not a Stripe sale.** This buyer
  captures emails on Kit, Beehiiv or Mailchimp far more often than they take card
  payments. A Stripe-only integration would miss most of their funnel.
- **They sell on Gumroad, Lemon Squeezy, Podia and Teachable**, not only raw Stripe.
  So the conversion mechanism has to be platform-agnostic.

Both point at the same answer: ship a **JavaScript snippet** for thank-you pages
first, and treat Stripe Connect as a later convenience. The snippet works
everywhere, is a fraction of the work, and matches how RevTrack does it
("paste our HTML code to your sales pages and thank you pages").

---

## 3. Feature scope

### v1, the paid-launch set

- Sign up and sign in by magic link
- Create a tracking link: paste a YouTube URL, choose a destination, get a link
- Redirect with click tracking
- **Bot filtering** — datacentre ASN, crawler user agent, non-HTML Accept
- **Publish gate** — clicks before the video is public are never counted
- **Conversion snippet** — one script tag on the thank-you page, optional value
- Dashboard: per video, showing views, clicks, CTR, conversions, revenue,
  conversion rate, daily trend, publish date, first click
- Shorts vs long-form split, automatic from duration
- Several links per video, each tracked separately
- Billing: $19/month, 14-day trial, self-serve cancel
- Data export as CSV

### v2

- **Custom domains** — `go.theirdomain.com` via Cloudflare for SaaS
- Stripe Connect for sales without a thank-you page

### v3, once OAuth verification clears

- One-click bulk update of every description on the channel

### Why custom domains are not in v1

Cut on the principle that the first launch ships the simplest thing that works.
Custom hostnames are the largest single item in v1 — a provisioning API, DNS
instructions, validation polling, TLS issuance states — and they would generate
most of the early support load, since every mistyped CNAME becomes an email to a
solo founder. Nobody is blocked without them: a link on `vtclink.com` works the
moment an account exists.

They are also not needed to solve the problem that prompted this product. The
original complaint was a link carrying the **wrong** brand under a video —
`go.onezine.studio` beneath a video about something else. `vtclink.com` is
neutral, so it carries no brand at all and confuses nobody. A branded link is an
upgrade, not the fix.

Say "custom domains coming soon" plainly on the pricing page rather than implying
a date.

### Deliberately not building

- Multi-touch funnel paths and viewer journeys — RevTrack's territory, expensive,
  and this buyer has a one-step funnel
- AI video suggestions
- Team seats
- Multiple channels per account
- A link shortener for its own sake. Bitly is free; do not compete there.

### What the pitch rests on

Four things RevTrack does not advertise, and all of them are provable rather than
promotional:

1. Clicks before a video goes public are not counted
2. Link-preview crawlers and datacentre traffic are filtered out
3. CTR measured against real YouTube view counts
4. Shorts and long form are never averaged together

"Honest numbers, no setup call, $19." That is the whole positioning.

---

## 4. Architecture

### Where each thing lives, and why

**Workers KV — slug lookup only.** The redirect runs on every click and wants a
sub-millisecond edge-cached read. KV is read-optimised at the edge; D1 is not.
Keep exactly one thing here: `slug → {destination, account}`. It is written rarely
and read constantly, which is KV's best case and avoids the write limits entirely.

**D1 — everything else.** Accounts, links, clicks, conversions, subscriptions.
The reason is the allowance, which is not close:

| | KV (paid) | D1 (paid) |
|---|---|---|
| Writes included | 1 million/month | 50 million rows/month |
| Reads included | 10 million/month | 25 billion rows/month |

D1 gives 50× the writes and 2,500× the reads. More importantly it removes the bug
the current tracker has: `bump()` does read-modify-write, so two clicks landing
together silently lose a count. In D1 a click is an `INSERT`, which cannot lose
anything. This matters the moment a customer cross-checks against YouTube Studio.

**Not Durable Objects.** They solve atomic counters, but append-only rows solve the
same problem more cheaply. Skip the complexity.

**Not AWS.** Nothing in this needs it, and a second cloud means a second bill, a
second set of credentials and twice the surface for Claude Code to get wrong.

**Not Analytics Engine** in v1. Revisit only if raw click-stream queries become
a feature.

### Click path

```
GET go.customer.com/{slug}
  → KV read: slug → destination, account_id          (edge, fast)
  → classify: bot filter + publish gate              (in memory)
  → 302 with attribution cookie                      (visitor is gone)
  → waitUntil: INSERT INTO clicks (...)              (D1, after response)
```

The visitor never waits on a database write. Same shape as the current Worker,
which is already correct about this.

### Aggregation

Dashboards must not scan the whole clicks table. A Cron Trigger rolls up daily
totals per link into a `daily_stats` table each night; the dashboard reads
rollups plus today's live rows. Keeps dashboard reads flat as history grows.

### Schema sketch

```
accounts      id, email, created_at, stripe_customer_id, plan_status, trial_ends_at
domains       id, account_id, hostname, cf_hostname_id, status
links         id, account_id, slug, video_id, label, destination, created_at
videos        video_id, title, published_at, duration_s, views, views_fetched_at
clicks        id, link_id, ts, counted, reason, country, asn
conversions   id, link_id, ts, type, value_cents, currency, dedupe_key
daily_stats   link_id, day, clicks, conversions, value_cents
```

`videos` is shared per video ID, not per link, so several links on one video cost
one YouTube API lookup between them. The current tracker already works this way.

### YouTube API quota

10,000 units/day for the whole project, shared across every customer. One
`videos.list` covers 50 videos for 1 unit. Cache per video for six hours. That
supports thousands of customers, but it is a shared ceiling, so meter it and
alert before it bites.

---

## 5. Costs

Verified against Cloudflare's pricing page, 17 October 2026.

| Subscribers | Revenue | Stripe | Cloudflare | Email | Total cost | Net | Margin |
|---|---|---|---|---|---|---|---|
| 10 | $190 | $9 | $5 | $0 | $15 | $175 | 92% |
| 100 | $1,900 | $85 | $5 | $20 | $111 | $1,789 | 94% |
| 500 | $9,500 | $426 | $45 | $20 | $492 | $9,008 | 95% |
| 1,000 | $19,000 | $851 | $95 | $20 | $967 | $18,033 | 95% |

**Infrastructure is effectively free; Stripe fees are the only real cost.**

- Workers Paid is $5/month flat and covers Workers, KV, D1 and Durable Objects
- Cloudflare for SaaS includes **100 custom hostnames free**, then $0.10 each
- D1's included allowance is 50 million row writes/month. At two rows per click
  that is 25 million clicks a month before a single cent — 250,000 clicks each
  for 100 customers, or 50,000 each for 500
- Resend is free to 3,000 emails/month, then $20

### How to keep it that way

- Never write to KV on the click path beyond what is unavoidable; clicks go to D1
- Roll up nightly so dashboard reads stay flat
- Cache YouTube responses for six hours, keyed by video not by link
- Bot filtering is also a cost control: roughly 56 of 60 requests in the live
  tracker's log were automated. Filtering them keeps rows out of D1.
- Annual billing at ~$190/year would cut Stripe's per-charge fee by about 90%
  per customer. Worth offering once churn is understood.

The genuine cost is support time, not infrastructure.

---

## 6. The link format

Baseline is what already works on `go.onezine.studio`:

```
go.customerdomain.com/{videoId}             first link on a video
go.customerdomain.com/{videoId}~{label}     each additional link
```

Keep the video ID as the default slug. It is self-documenting in the dashboard,
it cannot collide, and it means the customer can read a link and know which video
it belongs to. Allow renaming to a word slug.

Drop the `/v/` prefix the current tracker uses. It costs five characters under
every video and buys nothing once each customer has their own hostname.

### The shared zone changes the slug rule

`vtclink.com` is one hostname serving every customer who has not connected
a domain. That makes the slug namespace **global**, so the video ID can no longer
be the default slug: two customers tracking the same video would collide, and
slugs would be guessable across accounts.

So the rule becomes: **a short random base62 ID by default, renameable.**

```
vtclink.com/a7Kd2p                 shared zone, random ID
go.theirdomain.com/a7Kd2p          custom domain, same scheme
go.theirdomain.com/glaze-tips      renamed by the customer
```

Seven base62 characters is about 3.5 trillion combinations, so enumeration is
infeasible. One behaviour on every hostname is simpler than switching scheme by
host, and nobody reads a slug anyway — the dashboard shows the title and
thumbnail, and the customer pastes the link rather than typing it. It is also
shorter under a video than an 11-character video ID.

Uniqueness is enforced per hostname, not globally, so two customers on their own
domains can both hold `glaze-tips`.

**Store the hostname on the link row, not on the account.** This costs nothing
now and cannot be retrofitted cleanly later. When custom domains arrive in v2, a
customer will already have links published on `vtclink.com` under videos they may
not be able to bulk-edit, so those links must keep resolving for ever while new
ones are created on the new hostname. A link's hostname is therefore fixed at
creation, and an account can own links across several hostnames at once.

The current tracker's `{videoId}~{label}` scheme does not carry over, because it
exists to make slugs self-documenting in a KV browser, which is a single-tenant
concern. Several links per video survives; it just becomes several rows pointing
at one `video_id` rather than a naming convention.

### Abuse is a real hazard on a shared short domain

Phishers love shared link shorteners, and a single bad customer can get
`vtclink.com` flagged by Google Safe Browsing or a mail provider, which
breaks redirects for **every** customer on that hostname at once. Customers on
their own domain are insulated; everyone on the shared zone is not.

Minimum controls before the shared zone is public:

- A denylist check on destination URLs at creation time, and re-checked on edit
- Rate limit link creation per account, hard limit on trial accounts
- No redirects to another URL shortener, which is the standard cloaking trick
- A kill switch to disable one account's links without touching anyone else's
- Monitor the domain's Safe Browsing status and alert on change

---

## 7. Google OAuth verification

Needed only for v2's bulk description update, which requires
`https://www.googleapis.com/auth/youtube.force-ssl` — "See, edit, and permanently
delete your YouTube videos, ratings, comments and captions".

### The good news

**YouTube is not a restricted scope.** Google's restricted list is Gmail, Drive,
Fit, Chat, Data Portability, Photos Ambient and Health. YouTube is merely
*sensitive*, which means:

- No CASA third-party security assessment
- No annual re-certification
- No assessor fees
- Typical review time of **3–5 business days**, not weeks

This is materially cheaper and faster than I first assumed.

### You can defer it entirely

An app in **Testing** mode can be granted access by up to 100 test users with no
verification at all. The whole concierge and beta phase fits inside that. Testing
mode has a shorter refresh-token lifetime and shows an unverified-app warning, both
acceptable for hand-held early customers. Verification only blocks a public launch
of the bulk-update feature.

### The steps, in order

1. Create a Google Cloud project; enable **YouTube Data API v3**
2. Configure the OAuth consent screen: app name, support email, home page URI and
   privacy policy URI
3. The **home page must be public** (not behind a login), must describe the app,
   and must link to the privacy policy. A social profile does not count.
4. The **privacy policy must be on the same domain** as the home page, linked from
   the consent screen, and must disclose how you access, use, store and share
   Google user data. Your actual behaviour must match what it says.
5. Verify domain ownership in **Google Search Console**, using an account that is
   Owner or Editor on the Cloud project
6. Submit branding on the Cloud Console Branding page and run **Verify Branding**.
   The automated check takes minutes. **Publish within 7 days** or the result
   expires. Branding must be published before requesting data-access verification.
7. Declare every scope, with a **detailed justification** for the sensitive one,
   explicitly stating why a narrower scope will not do. The honest answer here is
   that reading descriptions is not enough; the product has to write them back.
8. Record a **demo video**, uploaded to YouTube as Unlisted, showing: the OAuth
   grant flow in English, the app name on the consent screen, the OAuth client ID
   visible in the browser address bar, and what the sensitive scope enables
9. Submit. Expect follow-up emails from Trust & Safety; each one pauses the clock.

### What to do now

Items 3 and 4 — a public home page and a privacy policy on viewtoclick.com —
are needed for the landing page anyway. Build them correctly the first time and
verification becomes a form-filling exercise later. Start the Cloud project and
Search Console verification as soon as the domain is bought, because they cost
nothing and remove the longest lead time from the critical path.

---

## 8. Building it with Claude Code

The goal is long autonomous runs. That works when the work is well specified and
verifiable, and fails when it is ambiguous. Most of the setup below exists to make
the work verifiable.

### Repository shape

```
/CLAUDE.md              rules, conventions, what not to touch
/PLAN.md                this document
/wrangler.toml          bindings, routes, environments (staging + production)
/src/                   worker source, one module per concern
/migrations/            D1 schema migrations, numbered
/test/                  vitest, runs against a real Workers runtime
/.dev.vars              local secrets, gitignored
```

The current tracker has **no wrangler config**, which is why it is deployed by
pasting into the dashboard. For a product that is untenable: a reproducible
`wrangler.toml` is the first thing to create. (Done for the tracker on 9 December 2026.)

### The thing that makes autonomy work: tests

Use `vitest` with `@cloudflare/vitest-pool-workers`. It runs the Worker in the
real runtime locally, with a local D1 and KV, so Claude Code can write a test,
run it, see it fail, fix it and repeat without touching your account. Without
this, an autonomous loop produces plausible code that was never executed.

Write acceptance tests first for the things that are easy to get subtly wrong:

- A click from a datacentre ASN is not counted
- A click before `published_at` is not counted
- A click from an Instagram in-app browser **is** counted
- Two links on one video count separately and share one video lookup
- A conversion with the same dedupe key counts once
- An account can only read its own links (the multi-tenancy test — write this
  early and never let it regress)

That last one deserves emphasis. The single worst failure mode for this product is
one customer seeing another's numbers. Make it a test, not a code review.

### Access Claude Code needs

Create a **scoped Cloudflare API token**, never the global key:

- Workers Scripts: Edit
- Workers KV Storage: Edit
- D1: Edit
- Workers Routes: Edit
- Account Settings: Read

Put it in `.dev.vars` and in the shell as `CLOUDFLARE_API_TOKEN`. No AWS
credentials, because there is no AWS.

Rules worth putting in `CLAUDE.md`:

- Deploy only to the **staging** environment; production deploys are manual
- Stripe **test mode keys only**; the live key never enters the repo or the shell
- Never run `wrangler d1 execute` against production without being asked
- Migrations are additive; no destructive schema changes without approval
- Every feature on its own branch, so the diff is reviewable

### How to run it

Give it one phase at a time with a written acceptance list, and tell it to loop
until `npm test` is green and `wrangler deploy --env staging` succeeds. Review the
diff per branch. Resist handing it the whole plan at once: the phases below are
sized so each is independently shippable, which is also what keeps a long run from
wandering.

Front-load every product decision. Section 1 exists precisely so Claude Code never
has to guess at one.

---

## 9. Sequence

**Phase 0 — validate (this week, no code)**
Buy viewtoclick.com, `vtclink.com` for the shared link zone, and the three defensive variants. Landing page with the four honest-numbers claims, a $19 price and
a waitlist. Link it under existing videos. Public home page and privacy policy
built properly, since OAuth verification will need them. Start the Google Cloud
project and Search Console verification.

**Phase 1 — concierge (weeks, barely any code)**
Three to five paying customers, onboarded by hand on their own Workers, billed
with a Stripe Payment Link. No accounts, no multi-tenancy, no billing code. The
point is to find the real support load and the real feature gaps before building
anything expensive. If nobody will pay $19 here, nothing downstream matters.

**Phase 2 — the product (months)**
Multi-tenant rewrite on D1, magic-link auth, the shared `vtclink.com` zone,
conversion snippet, dashboard, self-serve billing. Port the bot filter, publish
gate and grouping from v24 rather than reinventing them; they are the differentiators
and they already work.

**Phase 3 — the moat**
Google verification, then bulk description updating. Until that ships, onboarding
is "paste these links by hand" against RevTrack's one button, which is the single
biggest adoption gap.

**Phase 4 — growth**
A video about building it. The story is the distribution, not the software.

---

## 10. The risk worth restating

OneZine is mid-flight: Supabase migration, Cloudprinter, the open-items audit.
This is a second business with customers, uptime obligations and a support inbox,
and the redirect sits in other people's revenue path — if it goes down, their
sales stop.

The code is perhaps six weeks of work for anyone competent. The channel, the list
and the true story of building it for your own zine business are not. Which argues
for spending Phase 0 and 1 on distribution and evidence, and only then on D1.

---

## Sources

- RevTrack pricing and features, read from the live page 17 October 2026 —
  getrevtrack.com
- Cloudflare Workers, KV, D1 and Durable Objects pricing —
  developers.cloudflare.com/workers/platform/pricing/
- Cloudflare for SaaS plans and hostname pricing —
  developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/
- Google sensitive scope verification requirements —
  developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Google restricted scopes list (YouTube absent) —
  support.google.com/cloud/answer/13464325
