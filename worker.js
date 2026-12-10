/**
 * Link Tracker — clicks, conversions, revenue
 * Single-file Cloudflare Worker. No build step, no dependencies.
 *
 * v31 (10 December 2026): far fewer KV writes, and link checks no longer
 * count. Hits that don't count write nothing: the bots:{slug} counter
 * and the hits / hits:ok logs are gone, replaced by one JSON line per
 * /v/ request in Workers Logs (Cloudflare → Workers → link-tracker →
 * Logs). A counted click writes clicks: and daily: (plus first: once).
 * Two new rules, applied only to hits that would otherwise count: a
 * Referer on one of our own sites ("own-site referer"), and a click
 * within 3 minutes of POST /add for that video ("within 3 min of link
 * creation"; /add writes added:{videoId} with a 5-minute TTL). /hits
 * still shows the old logs, frozen.
 *
 * v30 (9 December 2026): the Label suggestions are a dropdown drawn by
 * the page in the dashboard's own style instead of the browser's
 * datalist box. It opens on focus showing the destination's full list,
 * filters as you type (with a "New label" hint when nothing matches),
 * takes arrow keys, Enter and Escape, and has a clear button. Changing
 * destination clears a label the new destination doesn't use, so a
 * leftover label no longer hides the list. Same data and rules as v29.
 *
 * v29 (9 December 2026): the create form's Label box suggests the
 * labels already used on links to the selected destination, most used
 * first, leaving out the label a blank box would produce anyway. Built
 * from the links the dashboard already loads: no new keys, no extra
 * reads. A blank label, typed labels and /add are unchanged.
 *
 * v28 (9 December 2026): re-adding a link that already exists now puts
 * it back in the index if it had dropped out (two links created a few
 * seconds apart could overwrite each other's index update, leaving a
 * working link the dashboard never showed). Re-submitting such a link
 * from the dashboard is the repair. An unlabelled re-submit also finds
 * a dropped link by its slug instead of making a "-2" duplicate.
 *
 * v27 (2 December 2026): same as v26, with each video's links folded
 * away by default; click "N links" under a title, or Show links, to open.
 *
 * v26 (2 December 2026): the dashboard lists every link again, one entry
 * per video with its links (description, pinned comment) underneath.
 * Per-link keys are read with KV bulk reads, so the old 65-link cap is
 * gone. The "Recent hits" link works. Video data is cached in one key,
 * ytcache. The dashboard no longer rewrites the index; a one-time check
 * adds back any slug the index is missing. Redirects, /add, /event and
 * /stripe are unchanged from v25.
 *
 * Routes:
 *   GET  /v/{slug}   log click, set attribution cookie, 302 to destination
 *   POST /stripe     Stripe webhook: checkout.session.completed
 *   POST /add        create a tracked link from a pasted YouTube URL
 *   POST /event      a conversion reported by another site of yours
 *   GET  /hits       password-gated, read-only: the hit logs as frozen in v31
 *   GET  /dashboard  password-gated HTML report
 *   GET  /health     "ok"
 *   *                302 to FALLBACK_URL
 *
 * Bindings (Worker → Settings):
 *   KV namespace  TRACK_KV
 *   Variables     FALLBACK_URL           https://onezine.studio
 *                 COOKIE_DOMAIN          .onezine.studio
 *                 DESTINATIONS           optional, the sites offered in the
 *                                        form's dropdown, as Name=URL pairs
 *                                        separated by commas
 *                 LINK_HOSTS             optional, comma separated, every
 *                                        hostname this Worker answers on,
 *                                        e.g. go.onezine.studio,go.petrgardian.com
 *                 DEFAULT_DESTINATION    optional, prefills the Add form.
 *                                        Falls back to FALLBACK_URL.
 *                 EXCLUDE_EMAILS         optional, comma-separated. Sales from
 *                                        these addresses are never counted.
 *   Secrets       EVENT_KEY              shared with your other sites so they
 *                                        can report conversions to /event
 *   Secrets       STRIPE_WEBHOOK_SECRET  whsec_... (from Stripe dashboard)
 *                 DASHBOARD_KEY          any long random string you invent
 *                 YT_API_KEY             optional, YouTube Data API v3 key
 *
 * KV layout:
 *   slug:{slug}              destination URL
 *   clicks:{slug}            total clicks
 *   conv:{slug}              completed checkouts
 *   ytcache                  views, publish date, duration and title of
 *                            every video, one key, refreshed every 6 hours
 *   yt:{video_id}            the same per video, before v26; left to expire
 *   daily:{slug}             the daily click trend, one key per link
 *   bots:{slug}              crawler hits, frozen since v31 (no longer written)
 *   prev:{slug}              previews generated (written by the main Worker)
 *   signup:{slug}            emails captured on another site of yours
 *   evt:{type}:{id}          idempotency marker for a reported event
 *   rev:{slug}               revenue by currency, minor units, one JSON key
 *   first:{slug}             date of the first human click
 *   index                    every slug, so the dashboard never lists
 *   hits                     the last 60 hits up to v30, frozen since v31
 *   hits:ok                  the last 60 counted hits up to v30, frozen
 *   added:{video_id}         ms timestamp of the last POST /add for the
 *                            video, 5-minute TTL (v31 quiet period)
 *   live:{video_id}          whether the video is public yet
 *   kind:{slug}              optional group override: long, shorts, other
 *   seen:{session_id}        idempotency marker, 30-day TTL
 *
 * Attribution chain:
 *   click -> cookie oz_vref = "{slug}.{ts}.{rand}"
 *         -> checkout Worker copies it to metadata[video_ref]
 *         -> this webhook reads the slug back off the session
 */

const COOKIE_NAME = "oz_vref";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 90; // 90 days
const SPARK_DAYS = 14;
// Outbound requests the dashboard may spend on titles in one page load.
const OEMBED_BUDGET = 15;
// Links whose daily trend is rebuilt from the old key format per load.
const BACKFILL_PER_LOAD = 3;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/health") return new Response("ok");

    if (url.pathname === "/stripe" && request.method === "POST") {
      return handleStripe(request, env);
    }

    if (url.pathname === "/event" && request.method === "POST") {
      return handleEvent(request, env);
    }

    if (url.pathname === "/add" && request.method === "POST") {
      return handleAdd(request, url, env);
    }

    if (url.pathname === "/dashboard") {
      return handleDashboard(url, env);
    }

    if (url.pathname === "/hits") {
      return handleHits(url, env);
    }

    const match = url.pathname.match(/^\/v\/([a-zA-Z0-9_~-]{1,64})$/);
    if (!match) return redirect(env.FALLBACK_URL);

    const slug = match[1];
    const destination = await env.TRACK_KV.get(`slug:${slug}`);

    // Unknown slug: send the visitor somewhere useful rather than a dead
    // end. Not counted, because we can't attribute it to anything.
    if (!destination) {
      logHit(slug, { ...classify(request), ok: false, reason: "unknown link" });
      return redirect(env.FALLBACK_URL);
    }

    // Counted after the response is sent, so tracking can never slow down
    // or break the visitor's journey.
    const verdict = classify(request);
    ctx.waitUntil(finishClick(env, slug, verdict, url.hostname));

    const cookie = [slug, Date.now(), crypto.randomUUID().slice(0, 8)].join(".");

    // The cookie follows the hostname this link was served on, so a link
    // on go.petrgardian.com reaches project.petrgardian.com by cookie
    // alone. A destination the cookie still cannot reach carries the
    // reference in the URL instead, and the receiving site hands it back
    // through POST /event.
    const cookieDomain = cookieDomainFor(url.hostname, env);
    const location = carriesRef(destination, cookieDomain)
      ? withRef(destination, cookie)
      : destination;

    return new Response(null, {
      status: 302,
      headers: new Headers({
        Location: location,
        "Cache-Control": "no-store",
        "Set-Cookie": [
          `${COOKIE_NAME}=${cookie}`,
          `Domain=${cookieDomain}`,
          "Path=/",
          `Max-Age=${COOKIE_MAX_AGE}`,
          "HttpOnly",
          "Secure",
          "SameSite=Lax",
        ].join("; "),
      }),
    });
  },
};

/* ── several hostnames, one tracker ─────────────────────────────────── */

// The tracker can answer on a hostname per site, so a link under a video
// carries the brand of wherever it goes: go.onezine.studio for the zine,
// go.petrgardian.com for the finder. One Worker, one KV namespace, one
// dashboard. Only the hostname on the published link differs.
//
// LINK_HOSTS lists them, comma separated. Each still needs its route
// adding to this Worker in Cloudflare; this variable only tells the
// tracker which link to hand you when you create one.
function linkHosts(env) {
  return String(env.LINK_HOSTS || "")
    .toLowerCase()
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
}

// How many labels two hostnames share, counting from the right.
// project.petrgardian.com and go.petrgardian.com share two.
function sharedLabels(a, b) {
  const x = String(a).toLowerCase().split(".").reverse();
  const y = String(b).toLowerCase().split(".").reverse();
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

// The hostname a new link should be published on: the one belonging to
// the same site as its destination. Falls back to whichever host you are
// looking at, so nothing breaks before LINK_HOSTS is set.
function linkHostFor(destination, env, fallback) {
  let host = "";
  try {
    host = new URL(destination).hostname.toLowerCase();
  } catch {
    return fallback;
  }

  let best = fallback;
  let score = 1; // a shared public suffix alone is not a match
  for (const candidate of linkHosts(env)) {
    const n = sharedLabels(candidate, host);
    if (n > score) {
      score = n;
      best = candidate;
    }
  }
  return best;
}

// The cookie domain for a request arriving on this host: the host minus
// its first label, so go.petrgardian.com sets a cookie that reaches
// project.petrgardian.com. COOKIE_DOMAIN still wins where it applies, so
// the original hostname keeps the exact behaviour it has today and no
// attribution in flight is lost.
function cookieDomainFor(host, env) {
  const explicit = String(env.COOKIE_DOMAIN || "").trim().toLowerCase();
  const bare = explicit.replace(/^\./, "");
  const h = String(host || "").toLowerCase();
  if (bare && (h === bare || h.endsWith(`.${bare}`))) return explicit;

  const parts = h.split(".");
  return `.${parts.length > 2 ? parts.slice(1).join(".") : parts.join(".")}`;
}

// The sites a link can point at, offered as a dropdown so a destination
// is chosen rather than typed. Set DESTINATIONS to a comma-separated list,
// each entry a name, an equals sign and a URL:
//
//   OneZine=https://onezine.studio,Project finder=https://project.petrgardian.com
//
// The name is yours; only the URL is used. An entry with no name is
// labelled by its hostname. With the variable unset, the form falls back
// to DEFAULT_DESTINATION as the only choice, and "Other" is always there
// for a one-off.
function destinations(env) {
  const out = [];
  for (const entry of String(env.DESTINATIONS || "").split(",")) {
    const text = entry.trim();
    if (!text) continue;
    const at = text.indexOf("=");
    const name = at > 0 ? text.slice(0, at).trim() : "";
    const url = (at > 0 ? text.slice(at + 1) : text).trim();
    if (!/^https:\/\/[^\s]+$/i.test(url)) continue;
    out.push({ name: name || siteOf(url) || url, url });
  }
  return out;
}

/* ── one video, several links ───────────────────────────────────────── */

// A slug is either a bare YouTube video ID, or a video ID, a tilde and a
// label: "F5HvqTedznw~project". That lets one video carry a link to each
// of your sites and count them separately, while every link created
// before this still works untouched.
//
// The tilde is deliberate. YouTube IDs use only letters, digits, hyphen
// and underscore, and a typed name is slugified down to the same set, so
// a tilde can never appear by accident and the split is never ambiguous.
const SLUG_SEP = "~";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// The YouTube video a slug belongs to, or "" for a named link such as an
// Instagram bio. Title, thumbnail, views, duration and the publish gate
// all key off this rather than the slug, so every link on a video shares
// them while keeping its own clicks.
function videoIdOf(slug) {
  const base = String(slug).split(SLUG_SEP)[0];
  return VIDEO_ID.test(base) ? base : "";
}

// The part after the tilde, which is what tells two links on the same
// video apart on the dashboard.
function labelOf(slug) {
  const parts = String(slug).split(SLUG_SEP);
  return parts.length > 1 ? parts.slice(1).join(SLUG_SEP) : "";
}

/* ── cross-domain attribution ───────────────────────────────────────── */

// The query parameter a destination on another domain receives. The
// receiving site keeps it and sends it back when someone converts.
const REF_PARAM = "oz_vref";

// True when the destination sits outside COOKIE_DOMAIN, so the cookie
// cannot reach it. A destination on the cookie's own domain is left
// untouched, because the cookie already does the job there and a stray
// parameter would only clutter the URL.
function carriesRef(destination, cookieDomain) {
  const base = String(cookieDomain || "").replace(/^\./, "").toLowerCase();
  if (!base) return false;
  try {
    const host = new URL(destination).hostname.toLowerCase();
    return host !== base && !host.endsWith(`.${base}`);
  } catch {
    return false;
  }
}

// Adds the reference without disturbing anything already in the URL:
// existing parameters, a fragment, or a reference the destination itself
// happens to set, which is left to win.
function withRef(destination, ref) {
  try {
    const url = new URL(destination);
    if (!url.searchParams.has(REF_PARAM)) url.searchParams.set(REF_PARAM, ref);
    return url.toString();
  } catch {
    return destination;
  }
}

/* ── bot filtering ──────────────────────────────────────────────────── */

// YouTube fetches every URL you put in a description to build its link
// preview, and so do Facebook, Instagram, Slack, WhatsApp and a long tail
// of crawlers. Those are real HTTP requests and must be served normally,
// but counting them credits a video with a click before a single person
// has seen it, and sets a false first-click date.
//
// Two signals, both from headers a browser sends anyway:
//   1. The user agent is a known crawler, or missing entirely.
//   2. The Accept header does not ask for HTML. Every browser asks for
//      text/html on a top-level navigation, in-app browsers included.
//      Most crawlers send */*.
const BOT_UA =
  /bot|crawl|spider|slurp|preview|fetch|monitor|scrap|archiv|headless|lighthouse|phantom|curl|wget|python-requests|okhttp|java\/|go-http|node-fetch|axios|libwww|httrack|facebookexternalhit|whatsapp|telegram|embedly|quora link|pinterest|skypeuripreview|vkshare|redditbot|applebot|bytespider|gptbot|claudebot|perplexity|ccbot|amazonbot|duckduckbot|yandex|baiduspider|semrush|ahrefs|mj12|dotbot|petalbot|screaming frog/i;

// Networks that serve crawlers and previewers rather than people. A
// consumer viewer arrives from a mobile carrier or home ISP; a link
// checker arrives from its owner's datacentre. This catches a fetcher
// that dresses itself up as a browser, which the user agent test cannot.
// Cloudflare's own AS13335 is deliberately absent, because WARP users
// are real people.
const DATACENTRE_ASN = new Set([
  15169, 396982, 19527, 36040, 36384, // Google, Google Cloud, YouTube
  16509, 14618, // Amazon
  8075, // Microsoft
  32934, // Meta
  54113, // Fastly
  14061, // DigitalOcean
  63949, // Akamai/Linode
  16276, // OVH
  24940, // Hetzner
  20473, // Vultr
]);

// Returns why a hit was or was not counted, so the reason can be logged
// and reviewed rather than guessed at.
function classify(request) {
  const ua = request.headers.get("User-Agent") || "";
  const accept = request.headers.get("Accept") || "";
  const cf = request.cf || {};
  const asn = Number(cf.asn) || null;

  const info = {
    ua: ua.slice(0, 160),
    asn,
    org: String(cf.asOrganization || "").slice(0, 60),
    country: cf.country || "",
    accept: accept.slice(0, 60),
    dest: request.headers.get("Sec-Fetch-Dest") || "",
    site: request.headers.get("Sec-Fetch-Site") || "",
    ref: (request.headers.get("Referer") || "").slice(0, 200),
  };

  if (!ua) return { ...info, ok: false, reason: "no user agent" };
  if (BOT_UA.test(ua)) return { ...info, ok: false, reason: "crawler user agent" };
  if (!accept.includes("text/html")) return { ...info, ok: false, reason: "not asking for HTML" };
  if (asn && DATACENTRE_ASN.has(asn)) {
    return { ...info, ok: false, reason: `datacentre AS${asn}` };
  }
  return { ...info, ok: true, reason: "counted" };
}

/* ── hit log ────────────────────────────────────────────────────────── */

// v31: one JSON line per /v/ request, in Workers Logs (Cloudflare →
// Workers → link-tracker → Logs; kept 3 days on the free plan). Up to v30
// this went to two KV keys, which cost two writes per hit and helped use
// up the free plan's 1,000 writes a day. Filter the logs on event = hit.
function logHit(slug, v) {
  console.log(JSON.stringify({
    event: "hit",
    slug,
    ok: v.ok,
    reason: v.reason,
    asn: v.asn,
    org: v.org,
    country: v.country,
    ua: v.ua,
    accept: v.accept,
    ref: v.ref,
    "sec-fetch-site": v.site,
  }));
}

/* ── link checks ────────────────────────────────────────────────────── */

// Opening every new link to check it looks exactly like a viewer: a real
// browser on a home connection. On 10 December 2026 each link in a
// rollout batch was opened twice within seconds of being created, once
// with Referer www.youtube.com and once with Referer onezine.studio. Two
// rules catch that, and run only on hits that would otherwise count.

// 1. A Referer on one of our own sites. A viewer reaches a tracked link
// from YouTube, Instagram or an app, never from our own pages. Our sites
// are the domains of LINK_HOSTS and of the host the link was served on:
// go.onezine.studio gives onezine.studio. DESTINATIONS is deliberately
// not used, because a destination can be someone else's site (a YouTube
// channel link would then stop counting YouTube clicks).
const NEVER_OWN = /(^|\.)(youtube\.com|youtu\.be|google\.com|instagram\.com|facebook\.com)$/;

function ownDomains(env, servedOn) {
  const out = new Set();
  for (const host of [...linkHosts(env), String(servedOn || "").toLowerCase()]) {
    const parts = host.split(".").filter(Boolean);
    if (parts.length < 2) continue; // localhost and the like
    const base = parts.length > 2 ? parts.slice(1).join(".") : parts.join(".");
    if (!NEVER_OWN.test(base) && !base.endsWith("workers.dev")) out.add(base);
  }
  return out;
}

function fromOwnSite(env, servedOn, referer) {
  let host = "";
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return false;
  }
  for (const d of ownDomains(env, servedOn)) {
    if (host === d || host.endsWith(`.${d}`)) return true;
  }
  return false;
}

// 2. A quiet period after POST /add. /add stamps added:{videoId} with the
// time (5-minute TTL, so the key cleans itself up); a click on that
// video's links within ADD_QUIET_MS of the stamp is the checker, not a
// viewer. Video links only: a named link has no video ID.
const ADD_QUIET_MS = 3 * 60 * 1000;
const ADD_STAMP_TTL = 300;

/* ── is the video public yet ────────────────────────────────────────── */

// The signal no proxy network can fake. A click on a link that only
// exists in an unpublished video's description cannot be a viewer: nobody
// can see that description yet. Scanners reach it because the link was
// created and pasted in before the video went live.
//
// oEmbed answers for public and unlisted videos and fails for scheduled
// or private ones, and needs no API key. The answer is cached: permanently
// once live, briefly while still scheduled, so the switch is picked up
// within ten minutes of publishing.
//
// Named links (Instagram, Facebook, newsletter) have no publish state and
// always count. A network failure counts too: losing a real click is
// worse than admitting one scanner.
async function isLive(env, slug) {
  const videoId = videoIdOf(slug);
  if (!videoId) return true;

  // Keyed on the video, so every link in that video's description shares
  // one answer and one lookup.
  const cached = await env.TRACK_KV.get(`live:${videoId}`);
  if (cached === "1") return true;
  if (cached === "-") return false;

  // Data already on file means the video went public at some point.
  const yt = await env.TRACK_KV.get(`yt:${videoId}`, "json");
  if (yt && yt.published) {
    await env.TRACK_KV.put(`live:${videoId}`, "1");
    return true;
  }

  let live = true;
  try {
    const watch = `https://www.youtube.com/watch?v=${videoId}`;
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      { cf: { cacheTtl: 300 } }
    );
    live = res.ok;
  } catch {
    live = true;
  }

  await env.TRACK_KV.put(
    `live:${videoId}`,
    live ? "1" : "-",
    live ? undefined : { expirationTtl: 600 }
  );
  return live;
}

// Everything that happens after the visitor has already been redirected.
// Only a counted click writes to KV (v31).
async function finishClick(env, slug, verdict, servedOn) {
  let final = verdict;
  let reads = null;

  if (final.ok && final.ref && fromOwnSite(env, servedOn, final.ref)) {
    final = { ...final, ok: false, reason: "own-site referer" };
  }

  if (final.ok) {
    const videoId = videoIdOf(slug);
    // The live check, the quiet-period stamp and the click counters in
    // one round. A rejected click wastes two reads; reads are cheap.
    const [live, added, currentRaw, daily] = await Promise.all([
      isLive(env, slug),
      videoId ? env.TRACK_KV.get(`added:${videoId}`) : null,
      env.TRACK_KV.get(`clicks:${slug}`),
      env.TRACK_KV.get(`daily:${slug}`, "json"),
    ]);
    const addedAt = parseInt(added || "0", 10);
    if (!live) {
      final = { ...final, ok: false, reason: "video not public yet" };
    } else if (addedAt && Date.now() - addedAt < ADD_QUIET_MS) {
      final = { ...final, ok: false, reason: "within 3 min of link creation" };
    } else {
      reads = { currentRaw, daily };
    }
  }

  logHit(slug, final);
  if (final.ok) await recordClick(env, slug, reads);
}

/* ── clicks ─────────────────────────────────────────────────────────── */

function redirect(to) {
  return new Response(null, {
    status: 302,
    headers: { Location: to || "/", "Cache-Control": "no-store" },
  });
}

// A counted click: two writes, plus first: once per link. Uncounted hits
// write nothing; up to v30 they bumped bots:{slug}, which nothing read.
// clicks: and daily: were read by finishClick.
async function recordClick(env, slug, { currentRaw, daily }) {
  const day = today();
  const key = `clicks:${slug}`;

  // The daily trend lives in one key per link, not one key per day. A key
  // per day meant the dashboard read fourteen of them for every link, and
  // a Worker may make only 1,000 KV calls per request, which put a hard
  // ceiling of about 38 links on the whole dashboard.
  const current = parseInt(currentRaw || "0", 10);
  const trend = daily || {};
  trend[day] = (trend[day] || 0) + 1;

  await Promise.all([
    env.TRACK_KV.put(key, String(current + 1)),
    env.TRACK_KV.put(`daily:${slug}`, JSON.stringify(trimTrend(trend))),
    // The first human click dates the link. Stamped once, using the read
    // we already did, so the dashboard never has to work it out.
    current === 0
      ? env.TRACK_KV.put(`first:${slug}`, day)
      : Promise.resolve(),
  ]);
}

// KV has no atomic increment. This read-modify-write can lose a count
// when two clicks land in the same instant — acceptable for traffic
// analytics, and the documented trade-off of the KV-only design.
async function bump(env, key, by) {
  const current = parseInt((await env.TRACK_KV.get(key)) || "0", 10);
  await env.TRACK_KV.put(key, String(current + by));
}

// The sparkline only ever shows SPARK_DAYS, so keep a little more than
// that and drop the rest. Without this the key grows by a line a day
// forever.
const TREND_DAYS = 60;

function trimTrend(trend) {
  const cutoff = new Date(Date.now() - TREND_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const out = {};
  for (const [day, count] of Object.entries(trend)) {
    if (day >= cutoff) out[day] = count;
  }
  return out;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/* ── Stripe webhook ─────────────────────────────────────────────────── */

async function handleStripe(request, env) {
  const body = await request.text();
  const signature = request.headers.get("Stripe-Signature");

  if (!(await verifyStripe(body, signature, env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("bad signature", { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("bad body", { status: 400 });
  }

  // Always 200 on events we don't care about, or Stripe retries forever.
  if (event.type !== "checkout.session.completed") return new Response("ignored");

  const session = event.data?.object || {};

  // Your own test purchases. The attribution cookie lasts 90 days, so any
  // tracking link you clicked while testing would otherwise claim every
  // order you place from that browser. Still a 200, so Stripe is happy.
  const buyer = String(
    session.customer_details?.email || session.customer_email || ""
  ).toLowerCase().trim();
  const excluded = String(env.EXCLUDE_EMAILS || "")
    .toLowerCase()
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  if (buyer && excluded.includes(buyer)) return new Response("excluded");

  // Cookie value is "{slug}.{timestamp}.{random}" — the slug is the head.
  const slug = String(session.metadata?.video_ref || "").split(".")[0];
  if (!/^[a-zA-Z0-9_~-]{1,64}$/.test(slug)) return new Response("untracked");

  // Stripe retries on any hiccup, and a retried event must not count twice.
  const seenKey = `seen:${session.id}`;
  if (await env.TRACK_KV.get(seenKey)) return new Response("duplicate");
  await env.TRACK_KV.put(seenKey, "1", { expirationTtl: 60 * 60 * 24 * 30 });

  const currency = (session.currency || "gbp").toLowerCase();
  const amount = parseInt(session.amount_total, 10) || 0; // minor units

  // Revenue lives in a single key per link, keyed by currency inside it.
  // One key per currency would mean listing a prefix on every dashboard
  // load, and list operations are the scarcest thing in the free tier.
  const revKey = `rev:${slug}`;
  const revenue = (await env.TRACK_KV.get(revKey, "json")) || {};
  revenue[currency] = (revenue[currency] || 0) + amount;

  await Promise.all([
    bump(env, `conv:${slug}`, 1),
    env.TRACK_KV.put(revKey, JSON.stringify(revenue)),
  ]);

  return new Response("ok");
}

async function verifyStripe(body, header, secret) {
  if (!header || !secret) return false;

  const parts = header.split(",").map((p) => p.trim().split("="));
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!timestamp || !signatures.length) return false;

  // Reject replays of an old, legitimately signed payload.
  const age = Math.abs(Date.now() / 1000 - parseInt(timestamp, 10));
  if (!Number.isFinite(age) || age > 300) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`)
  );
  const expected = [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return signatures.some((s) => timingSafeEqual(s, expected));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ── link titles ────────────────────────────────────────────────────── */

// Resolves a slug to a human title, thumbnail and source URL.
//
// Order of precedence:
//   1. KV key title:{slug} — a name you typed yourself. Always wins, and
//      is how non-YouTube links (ig-bio, newsletter) get a proper label.
//   2. The YouTube API data already fetched for views and durations. The
//      title arrives in the same batched call, so it costs nothing.
//   3. oEmbed, only when there is no API key or the video was not in the
//      API response. Budgeted, because a Worker may make a limited number
//      of outbound requests per invocation and a page full of brand new
//      links would otherwise try one each.
//   4. Nothing — the dashboard falls back to showing the raw slug.
async function linkMeta(env, slug, yt, budget) {
  const manual = await env.TRACK_KV.get(`title:${slug}`);
  if (manual) return { title: manual };

  // Everything below describes the video, so it is keyed on the video. Two
  // links in one description show the same title and thumbnail, told apart
  // by their label and destination.
  const videoId = videoIdOf(slug);
  if (!videoId) return {};

  if (yt && yt.title) {
    return {
      title: yt.title,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    };
  }

  const cached = await env.TRACK_KV.get(`meta:${videoId}`, "json");
  if (cached) return cached;
  if (!budget || !budget.spend()) return {};

  let meta = {};
  try {
    const watch = `https://www.youtube.com/watch?v=${videoId}`;
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      { cf: { cacheTtl: 3600 } }
    );
    if (res.ok) {
      const data = await res.json();
      if (data.title) {
        meta = {
          title: data.title,
          url: watch,
          thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        };
      }
    }
  } catch {
    // Network hiccup: fall through to an empty result, cached briefly.
  }

  await env.TRACK_KV.put(`meta:${videoId}`, JSON.stringify(meta), {
    expirationTtl: meta.title ? 60 * 60 * 24 * 30 : 60 * 60,
  });
  return meta;
}

// A small allowance of outbound requests, shared across one page load.
function makeBudget(n) {
  let left = n;
  return { spend: () => (left > 0 ? (left--, true) : false) };
}

/* ── grouping ───────────────────────────────────────────────────────── */

// YouTube has no "is this a Short" flag in the API, but it does give the
// duration, and the cutoff for a Short is three minutes. That separates
// your vertical and horizontal output without you labelling anything.
const SHORT_MAX_SECONDS = 180;

const GROUPS = {
  long: "YouTube long form",
  shorts: "YouTube Shorts",
  other: "Other links",
};

// "PT1H2M3S" -> 3723. Returns null for anything unparseable, including a
// live stream still in progress, which YouTube reports as "P0D".
function parseDuration(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(iso || ""));
  if (!m) return null;
  const [, h, min, sec] = m;
  const total = (+h || 0) * 3600 + (+min || 0) * 60 + (+sec || 0);
  return total > 0 ? total : null;
}

// A manual override in KV always wins, for the occasional video the
// duration rule gets wrong: set kind:{slug} to long, shorts or other.
function groupFor(slug, secs, override) {
  if (override && GROUPS[override]) return override;
  if (typeof secs !== "number") return "other";
  return secs <= SHORT_MAX_SECONDS ? "shorts" : "long";
}

// The destination's host, which is how a link is attributed to one of
// your sites. "www." is dropped so www and bare forms group together.
function siteOf(destination) {
  try {
    return new URL(destination).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/* ── YouTube data ───────────────────────────────────────────────────── */

// Views, publish date, duration and title for every slug that is a video
// ID, all in one KV key per video instead of three.
//
// One API call covers up to 50 videos, and asking for every part costs
// nothing extra: a videos.list call is one quota unit however many parts
// it returns. The record is cached for six hours, which is also how often
// view counts refresh.
//
// A video the API does not return is private, scheduled, or deleted. It
// gets an empty record, so the dashboard stops asking until the cache
// expires and picks the real data up within six hours of it going live.
//
// Without YT_API_KEY set this returns nothing, and the dashboard falls
// back to the first-click date and to oEmbed for titles.
const YT_TTL = 60 * 60 * 6;

// v26: every video's record lives in ONE key, ytcache, instead of one
// yt:{video_id} key per video. The dashboard now shows every video, and
// refreshing a key per video every six hours would have spent a hundred
// or more of the free plan's 1,000 daily writes. One key costs one write
// per refresh. The old yt:{video_id} keys are left alone and simply expire.
const YT_CACHE = "ytcache";

async function fetchVideoData(env, slugs) {
  // Distinct videos, not slugs: several links can share one video, and it
  // should still be looked up once.
  const ids = [...new Set(slugs.map(videoIdOf).filter(Boolean))];

  let cache = null;
  try {
    cache = await env.TRACK_KV.get(YT_CACHE, "json");
  } catch {
    cache = null;
  }
  if (!cache || typeof cache !== "object" || !cache.videos) cache = { at: 0, videos: {} };

  const out = { ...cache.videos };
  const stale = Date.now() - (cache.at || 0) > YT_TTL * 1000;
  const want = stale ? ids : ids.filter((id) => !(id in out));

  // Without an API key the cached record is still used, so a key removed
  // later does not blank the dashboard immediately.
  if (!env.YT_API_KEY || !want.length) return out;

  let fetched = 0;
  let failed = false;
  for (let i = 0; i < want.length; i += 50) {
    const batch = want.slice(i, i + 50);
    try {
      const res = await fetch(
        "https://www.googleapis.com/youtube/v3/videos" +
          `?part=statistics,snippet,contentDetails&id=${batch.join(",")}&key=${env.YT_API_KEY}`
      );
      if (!res.ok) {
        failed = true;
        continue;
      }
      const data = await res.json();

      const returned = new Set();
      for (const item of data.items || []) {
        returned.add(item.id);
        out[item.id] = {
          views: parseInt(item.statistics?.viewCount || "0", 10),
          published: item.snippet?.publishedAt || null,
          seconds: parseDuration(item.contentDetails?.duration),
          title: item.snippet?.title || null,
        };
      }
      // Private, scheduled or deleted: an empty record, so it is not asked
      // for again until the next refresh.
      for (const id of batch) {
        if (!returned.has(id)) out[id] = {};
      }
      fetched += batch.length;
    } catch {
      failed = true;
    }
  }

  if (fetched) {
    // A partial failure keeps the old timestamp, so the next load retries.
    const at = stale && !failed ? Date.now() : cache.at || 0;
    try {
      await env.TRACK_KV.put(YT_CACHE, JSON.stringify({ at, videos: out }));
    } catch {
      // Out of writes for the day: the data is still shown this time.
    }
  }

  return out;
}

/* ── link creation ──────────────────────────────────────────────────── */

const YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "www.youtu.be",
]);

// Pulls the 11-character video ID out of anything you might paste: a watch
// URL, a share link, a Shorts or Live URL, an embed, or a bare ID. Extra
// query parameters (playlist, timestamp, si= share token) are ignored.
// Returns null when the input is not a YouTube video.
function parseVideoId(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;

  const bare = /^[A-Za-z0-9_-]{11}$/;
  if (bare.test(raw)) return raw;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!YT_HOSTS.has(url.hostname.toLowerCase())) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  let candidate = null;

  if (url.hostname.toLowerCase().endsWith("youtu.be")) {
    candidate = segments[0];
  } else if (segments[0] === "watch") {
    candidate = url.searchParams.get("v");
  } else if (["shorts", "live", "embed", "v"].includes(segments[0])) {
    candidate = segments[1];
  }

  return candidate && bare.test(candidate) ? candidate : null;
}

// Paths that belong to the Worker itself, so they can never become a slug.
const RESERVED = new Set([
  "add",
  "event",
  "dashboard",
  "health",
  "stripe",
  "v",
  "favicon.ico",
  "robots.txt",
]);

// True for anything that looks like a web address rather than a plain name.
// Used to reject a non-YouTube URL with a useful message instead of quietly
// mangling it into a slug like "vimeo-com-123456".
function looksLikeUrl(raw) {
  return (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ||
    /^(mailto|tel|sms|ftp|file|data|javascript):/i.test(raw) ||
    /^[a-z0-9-]+(\.[a-z0-9-]+)+([\/?#]|$)/i.test(raw)
  );
}

// "Instagram Gardian Studio" -> "instagram-gardian-studio". The result is
// visible in the published link, so it is kept short and lowercase.
function slugify(name) {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

// Creates slug:{id} pointing at the destination, then primes the title
// cache so the new row shows its thumbnail on the very next dashboard load
// rather than waiting for the first click.
//
// An existing link is never overwritten. Pasting the same video twice just
// returns the link you already have, with its current destination intact.
async function handleAdd(request, url, env) {
  const json = (obj, status) =>
    new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  let payload = {};
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Bad request body." }, 400);
  }

  // Same gate as the dashboard, and the key travels in the body rather
  // than the query string so it stays out of logs and referrers.
  const key = String(payload.key || url.searchParams.get("key") || "");
  if (!env.DASHBOARD_KEY || !timingSafeEqual(key, env.DASHBOARD_KEY)) {
    return new Response("Not found", { status: 404 });
  }

  const raw = String(payload.url || "").trim();
  if (!raw) {
    return json({ error: "Paste a YouTube link, or type a name." }, 400);
  }

  // Two kinds of link live side by side in the same KV layout. A YouTube
  // video uses its ID as the slug and gets its title from oEmbed. Anything
  // else (an Instagram bio, a Facebook page, a newsletter) is named by
  // hand, and that name is written to title:{slug} so the dashboard shows
  // it instead of the bare slug.
  const videoId = parseVideoId(raw);
  let slug;
  let manualTitle = null;

  if (videoId) {
    slug = videoId;
  } else {
    if (looksLikeUrl(raw)) {
      return json(
        {
          error:
            "That is not a YouTube video. For any other link, type a plain name instead, like Instagram Gardian.",
        },
        400
      );
    }
    manualTitle = raw.slice(0, 60);
    slug = slugify(raw);
    if (!slug) {
      return json({ error: "That name has no letters or numbers in it." }, 400);
    }
    if (RESERVED.has(slug)) {
      return json({ error: `"${slug}" is reserved. Pick a different name.` }, 400);
    }
  }

  const destination = String(
    payload.destination || env.DEFAULT_DESTINATION || env.FALLBACK_URL || ""
  ).trim();
  if (!/^https:\/\/[^\s]+$/i.test(destination)) {
    return json({ error: "Destination must be a full https:// URL." }, 400);
  }

  // v31: the link is about to be pasted and probably checked. Clicks on
  // this video's links in the next 3 minutes don't count (see finishClick).
  if (videoId) {
    await env.TRACK_KV.put(`added:${videoId}`, String(Date.now()), {
      expirationTtl: ADD_STAMP_TTL,
    });
  }

  // A video can carry a link to each of your sites. The first link on a
  // video keeps the bare video ID, so nothing already published changes;
  // a second link to a different destination gets a label appended.
  const existing = await env.TRACK_KV.get(`slug:${slug}`);

  // v25: a typed label on a video that already has a link asks for that
  // exact labelled link, e.g. "pin" for a pinned comment. It is created
  // even when the video already links to the same destination, so two
  // placements of one offer are counted separately. Re-sending the same
  // label hands back the link already there.
  const typedLabel = videoId ? slugify(String(payload.label || "").slice(0, 24)) : "";
  if (existing && typedLabel) {
    const wanted = `${slug}${SLUG_SEP}${typedLabel}`;
    const current = await env.TRACK_KV.get(`slug:${wanted}`);
    if (current) {
      if (current.replace(/\/+$/, "") !== destination.replace(/\/+$/, "")) {
        return json(
          { error: `This video already has a "${typedLabel}" link to a different destination. Pick another label.` },
          400
        );
      }
      // v28: the link may have dropped out of the index; put it back.
      await addToIndex(env, wanted);
      return json({
        ok: true,
        existing: true,
        link: `https://${linkHostFor(current, env, url.hostname)}/v/${wanted}`,
        slug: wanted,
        label: typedLabel,
        destination: current,
      });
    }
    slug = wanted;
  } else if (existing) {
    const same = existing.replace(/\/+$/, "") === destination.replace(/\/+$/, "");
    if (same || !videoId) {
      // The same destination, or a named link, which has no video to hang
      // a second link off. Hand back what is already there, making sure
      // the index still lists it (v28).
      await addToIndex(env, slug);
      return json({
        ok: true,
        existing: true,
        link: `https://${linkHostFor(existing, env, url.hostname)}/v/${slug}`,
        slug,
        destination: existing,
      });
    }

    // A link to this destination may already exist on this video, from an
    // earlier session. Hand that one back rather than making a near
    // duplicate, so re-pasting is how you recover a link you mislaid.
    const twin = await siblingFor(env, slug, destination);
    if (twin) {
      return json({
        ok: true,
        existing: true,
        link: `https://${linkHostFor(destination, env, url.hostname)}/v/${twin}`,
        slug: twin,
        label: labelOf(twin),
        destination,
      });
    }

    const taken = await nextFreeSlug(env, slug, destination, payload.label);
    if (!taken) {
      return json(
        { error: "This video already has links to that many destinations." },
        400
      );
    }
    if (taken.existing) {
      // v28: a link to this destination exists under the expected slug
      // but siblingFor missed it because the index lost it. Re-index it
      // and hand it back instead of making a duplicate.
      await addToIndex(env, taken.slug);
      return json({
        ok: true,
        existing: true,
        link: `https://${linkHostFor(destination, env, url.hostname)}/v/${taken.slug}`,
        slug: taken.slug,
        label: labelOf(taken.slug),
        destination,
      });
    }
    slug = taken.slug;
  }

  const link = `https://${linkHostFor(destination, env, url.hostname)}/v/${slug}`;
  await env.TRACK_KV.put(`slug:${slug}`, destination);
  await addToIndex(env, slug);

  let title = manualTitle;
  if (manualTitle) {
    // A manual title always wins in linkMeta, so no oEmbed call is needed.
    await env.TRACK_KV.put(`title:${slug}`, manualTitle);
  } else {
    // Clear any cached miss from a previous dashboard load, so a video that
    // was private or unpublished then gets looked up fresh now.
    await env.TRACK_KV.delete(`meta:${videoIdOf(slug)}`);
    // One outbound request is allowed here, so a brand new video still
    // gets its real title on the card straight after you create the link.
    const meta = await linkMeta(env, slug, null, makeBudget(1));
    title = meta.title || null;
  }

  return json({
    ok: true,
    existing: false,
    link,
    slug,
    label: labelOf(slug),
    destination,
    title,
  });
}

// An existing link on the same video pointing at the same place, if there
// is one. Destinations are compared ignoring a trailing slash, since
// https://example.com and https://example.com/ are the same page.
async function siblingFor(env, videoSlug, destination) {
  const videoId = videoSlug.split(SLUG_SEP)[0];
  const want = destination.replace(/\/+$/, "");

  for (const slug of await readIndex(env)) {
    if (videoIdOf(slug) !== videoId) continue;
    const dest = await env.TRACK_KV.get(`slug:${slug}`);
    if (dest && dest.replace(/\/+$/, "") === want) return slug;
  }
  return null;
}

// Finds a free slug for an additional link on a video. The label is the
// one you typed, or the destination's name when you typed nothing, and a
// number is appended only if that is taken too. A candidate that already
// points at the same destination is returned with existing: true, so a
// link missing from the index is reused rather than duplicated (v28).
async function nextFreeSlug(env, videoSlug, destination, typed) {
  const videoId = videoSlug.split(SLUG_SEP)[0];
  const base =
    slugify(String(typed || "").slice(0, 24)) || hostLabel(destination) || "b";
  const want = destination.replace(/\/+$/, "");

  for (let n = 1; n <= 20; n++) {
    const candidate = `${videoId}${SLUG_SEP}${n === 1 ? base : `${base}-${n}`}`;
    const current = await env.TRACK_KV.get(`slug:${candidate}`);
    if (!current) return { slug: candidate, existing: false };
    if (current.replace(/\/+$/, "") === want) return { slug: candidate, existing: true };
  }
  return null;
}

// "https://project.petrgardian.com/" -> "project". The most recognisable
// part of a destination, and short enough to live in a published link.
function hostLabel(destination) {
  try {
    const host = new URL(destination).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".");
    return slugify(parts.length > 2 ? parts[0] : parts[0]);
  } catch {
    return "";
  }
}

/* ── conversions reported by your other sites ───────────────────────── */

// Conversions that happen somewhere the tracker cannot see. A site of
// yours calls this when someone converts, passing the reference it was
// handed in the URL, and the tracker credits the link that sent them.
//
// The type decides which counter moves. Adding a new one here is the only
// change needed to track a new kind of conversion.
const EVENT_TYPES = {
  signup: "signup", // email captured, e.g. the project finder
  preview: "prev", // zine preview generated
};

async function handleEvent(request, env) {
  const json = (obj, status) =>
    new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  // A separate key from the dashboard's, so a site that reports events
  // never holds the credentials to read your figures.
  const sent = request.headers.get("X-Event-Key") || "";
  if (!env.EVENT_KEY || !timingSafeEqual(sent, env.EVENT_KEY)) {
    return new Response("Not found", { status: 404 });
  }

  let payload = {};
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Bad request body." }, 400);
  }

  const counter = EVENT_TYPES[String(payload.type || "")];
  if (!counter) {
    return json(
      { error: `Unknown type. Use one of: ${Object.keys(EVENT_TYPES).join(", ")}.` },
      400
    );
  }

  // The reference is the whole cookie value; the slug is its head. An
  // untracked visitor is a normal, successful outcome, not an error: most
  // signups will arrive with no reference at all.
  const slug = String(payload.ref || "").split(".")[0];
  if (!slug) return json({ ok: true, tracked: false });
  if (!/^[a-zA-Z0-9_~-]{1,64}$/.test(slug)) {
    return json({ error: "Malformed reference." }, 400);
  }
  if (!(await env.TRACK_KV.get(`slug:${slug}`))) {
    return json({ ok: true, tracked: false, reason: "unknown link" });
  }

  // An optional id makes the call safe to retry. Send the same one and
  // the event counts once, however many times it arrives.
  const id = String(payload.id || "").slice(0, 120);
  if (id) {
    const seen = `evt:${counter}:${id}`;
    if (await env.TRACK_KV.get(seen)) {
      return json({ ok: true, tracked: true, duplicate: true, slug });
    }
    await env.TRACK_KV.put(seen, "1", { expirationTtl: 60 * 60 * 24 * 30 });
  }

  await bump(env, `${counter}:${slug}`, 1);
  return json({ ok: true, tracked: true, slug, type: payload.type });
}

/* ── the link index ─────────────────────────────────────────────────── */

// Every slug, in one key. The dashboard used to find its links with a
// list operation on the slug: prefix, and the free tier allows only 1,000
// list operations a day against 100,000 reads, so a single read here is
// worth far more than it looks.
const INDEX = "index";
const MIGRATED = "migrated:v15";

async function readIndex(env) {
  return (await env.TRACK_KV.get(INDEX, "json")) || [];
}

async function addToIndex(env, slug) {
  const index = await readIndex(env);
  if (index.includes(slug)) return;
  index.push(slug);
  await env.TRACK_KV.put(INDEX, JSON.stringify(index));
}

// Runs once, on the first dashboard load after deploying. It spends a
// burst of list operations to build the keys that make listing
// unnecessary from then on:
//   index          every slug
//   first:{slug}   the earliest daily click key
//   rev:{slug}     the per-currency revenue keys, merged into one
//
// The old rev:{slug}:{currency} keys are left in place rather than
// deleted. They cost nothing to keep, and deletes have their own daily
// cap that is not worth spending here.
async function migrate(env) {
  const list = await env.TRACK_KV.list({ prefix: "slug:" });
  const slugs = list.keys.map(({ name }) => name.slice(5));
  await env.TRACK_KV.put(INDEX, JSON.stringify(slugs));

  for (const slug of slugs) {
    const [clickKeys, revKeys, alreadyMerged] = await Promise.all([
      env.TRACK_KV.list({ prefix: `clicks:${slug}:` }),
      env.TRACK_KV.list({ prefix: `rev:${slug}:` }),
      env.TRACK_KV.get(`rev:${slug}`),
    ]);

    const first = clickKeys.keys[0]?.name.split(":")[2] || null;
    if (first) await env.TRACK_KV.put(`first:${slug}`, first);

    // Only merge if the new key is not already there, so re-running this
    // can never double-count revenue.
    if (!alreadyMerged && revKeys.keys.length) {
      const merged = {};
      for (const { name } of revKeys.keys) {
        const currency = name.split(":")[2];
        merged[currency] =
          (merged[currency] || 0) +
          parseInt((await env.TRACK_KV.get(name)) || "0", 10);
      }
      await env.TRACK_KV.put(`rev:${slug}`, JSON.stringify(merged));
    }
  }

  await env.TRACK_KV.put(MIGRATED, new Date().toISOString());
  return slugs;
}

/* ── hit log page ───────────────────────────────────────────────────── */

async function handleHits(url, env) {
  const key = url.searchParams.get("key") || "";
  if (!env.DASHBOARD_KEY || !timingSafeEqual(key, env.DASHBOARD_KEY)) {
    return new Response("Not found", { status: 404 });
  }

  const [log, countedLog] = await Promise.all([
    env.TRACK_KV.get("hits", "json"),
    env.TRACK_KV.get("hits:ok", "json"),
  ]).then((r) => [r[0] || [], r[1] || []]);

  const counted = log.filter((h) => h.ok).length;

  // v26: the video title next to each slug, from the one cached key.
  let videos = {};
  try {
    videos = ((await env.TRACK_KV.get(YT_CACHE, "json")) || {}).videos || {};
  } catch {
    videos = {};
  }
  const titleOf = (slug) => (videos[videoIdOf(slug)] || {}).title || "";

  const render = (entries) =>
    entries.length
    ? entries
        .map(
          (h) => `
      <tr class="${h.reason === "counted" ? "yes" : "no"}">
        <td class="t">${esc(h.t.slice(5, 16).replace("T", " "))}</td>
        <td>${esc(titleOf(h.slug) || h.slug)}<span>${titleOf(h.slug) ? esc(h.slug) : ""}</span></td>
        <td class="verdict">${esc(h.reason)}</td>
        <td>${esc(h.org || (h.asn ? "AS" + h.asn : "—"))}<span>${esc(
            h.country || ""
          )}</span></td>
        <td class="ua">${esc(h.ua || "—")}<span>${esc(
            [h.dest, h.accept].filter(Boolean).join("  ")
          )}</span></td>
        <td class="ua">${esc(h.ref || "—")}</td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="empty">Nothing recorded yet.</td></tr>`;

  const rows = render(log);
  const countedRows = render(countedLog);

  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Recent hits</title>
<style>
  :root { --ink:#10131a; --paper:#fbfbf9; --line:#e2e2dc; --muted:#6b7280; --live:#2f4bdb; }
  * { box-sizing:border-box; }
  body { margin:0; padding:40px 24px 80px; background:var(--paper); color:var(--ink);
    font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; }
  .wrap { max-width:1200px; margin:0 auto; }
  h1 { font-size:13px; font-weight:600; letter-spacing:.12em; text-transform:uppercase;
    color:var(--muted); margin:0 0 6px; }
  p.lead { color:var(--muted); margin:0 0 24px; font-size:13px; }
  a.back { color:var(--live); }
  .tabs { display:flex; gap:8px; margin:0 0 18px; }
  .tabs button {
    font:600 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;
    letter-spacing:.06em; text-transform:uppercase;
    color:var(--muted); background:transparent;
    border:1px solid var(--line); border-radius:4px;
    padding:9px 14px; cursor:pointer;
  }
  .tabs button:hover { color:var(--ink); border-color:var(--ink); }
  .tabs button[data-on] { color:var(--live); border-color:var(--live); }
  table { width:100%; border-collapse:collapse; }
  th { text-align:left; font-size:11px; font-weight:600; letter-spacing:.1em;
    text-transform:uppercase; color:var(--muted); padding:12px 10px;
    border-bottom:1px solid var(--line); }
  td { padding:11px 10px; border-bottom:1px solid var(--line); vertical-align:top;
    word-break:break-word; }
  th:first-child, td:first-child { padding-left:0; }
  th:last-child, td:last-child { padding-right:0; }
  td.t { white-space:nowrap; font-variant-numeric:tabular-nums; color:var(--muted); }
  td.ua { font:12px ui-monospace,Menlo,monospace; max-width:340px; }
  td span { display:block; font-size:11px; color:var(--muted); margin-top:3px; }
  .verdict { font-weight:600; white-space:nowrap; }
  tr.yes .verdict { color:#1a7f47; }
  tr.no .verdict { color:#b02a2a; }
  tr.no { opacity:.72; }
  .empty { color:var(--muted); padding:40px 0; text-align:center; }
  p.moved { margin:0 0 16px; padding:12px 14px; border:1px solid var(--live); border-radius:4px; font-size:13px; }
</style>
</head><body><div class="wrap">
  <h1>Recent hits</h1>
  <p class="moved">Hit logging moved to Workers Logs in v31 (10 December 2026): Cloudflare → Workers → link-tracker → Logs, filter on <code>event = hit</code>, kept 3 days. What follows is the old log, frozen when v31 went live; nothing is added to it.</p>
  <p class="lead">Newest first, times UTC. Of the last ${log.length} requests of any kind,
    ${counted} counted and ${log.length - counted} were filtered.
    <a class="back" href="/dashboard?key=${encodeURIComponent(key)}">Back to the tracker</a></p>

  <div class="tabs">
    <button type="button" data-view="ok" data-on="1">Counted clicks (${countedLog.length})</button>
    <button type="button" data-view="all">Everything (${log.length})</button>
  </div>

  <table>
    <thead><tr>
      <th>When</th><th>Link</th><th>Verdict</th><th>Network</th>
      <th>User agent</th><th>Referer</th>
    </tr></thead>
    <tbody id="ok">${countedRows}</tbody>
    <tbody id="all" hidden>${rows}</tbody>
  </table>

  <script>
  (function () {
    var buttons = Array.prototype.slice.call(document.querySelectorAll('.tabs button'));
    buttons.forEach(function (button) {
      button.addEventListener('click', function () {
        var want = button.getAttribute('data-view');
        buttons.forEach(function (other) {
          if (other === button) other.setAttribute('data-on', '1');
          else other.removeAttribute('data-on');
        });
        ['ok', 'all'].forEach(function (id) {
          document.getElementById(id).hidden = id !== want;
        });
      });
    });
  })();
  </script>
</div></body></html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}

// Links that predate the consolidated trend key still have their history
// in the old one-key-per-day format. Rebuild it on sight, a few links per
// page load, so sparklines keep their history without the read cost that
// caused the problem in the first place.
async function readTrend(env, slug, days, backfill) {
  const stored = await env.TRACK_KV.get(`daily:${slug}`, "json");
  if (stored) return stored;
  if (!backfill.spend()) return {};

  const trend = {};
  await Promise.all(
    days.map(async (d) => {
      const n = parseInt((await env.TRACK_KV.get(`clicks:${slug}:${d}`)) || "0", 10);
      if (n > 0) trend[d] = n;
    })
  );

  await env.TRACK_KV.put(`daily:${slug}`, JSON.stringify(trend));
  return trend;
}

/* ── dashboard ──────────────────────────────────────────────────────── */


/* ── dashboard ──────────────────────────────────────────────────────── */

// v26: the dashboard reads every link, not just the newest 65.
//
// Up to v25 each link cost about thirteen separate KV reads, and a Worker
// may make only 1,000 KV calls per request, so the page showed the newest
// 65 links and silently left the rest out. Adding pinned-comment links to
// 31 videos on 1 December pushed every older link off the page, which
// looked like the history had been wiped. It had not: the click keys were
// all still there.
//
// Now the per-link keys are fetched with KV bulk reads, up to 100 keys in
// one call, and a bulk read counts as one call against that limit. Reads
// still count per key toward the free plan's 100,000 a day, about ten per
// link per page load.
const LINK_FIELDS = ["slug", "clicks", "conv", "prev", "signup", "daily", "rev", "title", "kind", "first"];
const RECONCILED = "migrated:v26";

async function kvMany(env, keys) {
  const out = new Map();
  const chunks = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));

  await Promise.all(
    chunks.map(async (chunk) => {
      let got = null;
      try {
        got = await env.TRACK_KV.get(chunk);
      } catch {
        got = null;
      }
      if (got instanceof Map) {
        for (const k of chunk) out.set(k, got.get(k) ?? null);
        return;
      }
      // A runtime without bulk reads: one call per key.
      const values = await Promise.all(chunk.map((k) => env.TRACK_KV.get(k)));
      chunk.forEach((k, j) => out.set(k, values[j]));
    })
  );
  return out;
}

function parseJson(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Runs once after deploying v26. Lists every slug: key and adds any the
// index is missing, so a link that dropped out of the index (a concurrent
// write, or the old self-heal below) shows up again with its history.
// It only ever adds to the index, never removes. One or two list calls
// and at most two writes, once.
async function reconcileIndex(env, index) {
  const done = await env.TRACK_KV.get(RECONCILED, "json");
  if (done) return { index, recovered: done.added || 0 };

  const found = [];
  let cursor;
  do {
    const page = await env.TRACK_KV.list({ prefix: "slug:", cursor });
    for (const { name } of page.keys) found.push(name.slice(5));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);

  // Re-read just before writing so a link created a moment ago is kept.
  const latest = await readIndex(env);
  const merged = [...new Set([...latest, ...index])];
  const have = new Set(merged);
  const missing = found.filter((s) => !have.has(s));
  if (missing.length) {
    merged.push(...missing);
    await env.TRACK_KV.put(INDEX, JSON.stringify(merged));
  }
  await env.TRACK_KV.put(
    RECONCILED,
    JSON.stringify({ at: new Date().toISOString(), added: missing.length, total: found.length })
  );
  return { index: merged, recovered: missing.length };
}

// Where a link sits, from its label. The first link on a video and a link
// labelled after its own site are the description links; "pin" and
// "projectpin" are the pinned comment.
function placementOf(label, destination) {
  const l = String(label || "").toLowerCase();
  if (!l || l === "desc" || l === "description" || l === hostLabel(destination)) {
    return { name: "Description", order: 0 };
  }
  if (/pin$/.test(l)) return { name: "Pinned comment", order: 1 };
  return { name: label, order: 2 };
}

async function handleDashboard(url, env) {
  const key = url.searchParams.get("key") || "";
  if (!env.DASHBOARD_KEY || !timingSafeEqual(key, env.DASHBOARD_KEY)) {
    return new Response("Not found", { status: 404 });
  }

  // One-time, on the first load after deploying v15. Afterwards this is a
  // single cheap read that finds the flag already set.
  if (!(await env.TRACK_KV.get(MIGRATED))) await migrate(env);

  const { index, recovered } = await reconcileIndex(env, await readIndex(env));
  const slugs = [...new Set(index)];

  const days = lastDays(SPARK_DAYS);
  const keys = slugs.flatMap((s) => LINK_FIELDS.map((f) => `${f}:${s}`));
  const [kv, video] = await Promise.all([kvMany(env, keys), fetchVideoData(env, slugs)]);

  // Titles normally come from the YouTube data above; this allowance is
  // only for the few videos that need oEmbed instead.
  const budget = makeBudget(OEMBED_BUDGET);
  // Links from before v15 kept their history one key per day. Rebuilding
  // one costs SPARK_DAYS reads and a write, so only a few per load, and
  // only for links that have actually been clicked.
  const backfill = makeBudget(BACKFILL_PER_LOAD);
  const metaFor = new Map();

  const choices = destinations(env);
  const siteNames = new Map(choices.map((d) => [siteOf(d.url), d.name]));

  const links = (
    await Promise.all(
      slugs.map(async (slug) => {
        const g = (f) => kv.get(`${f}:${slug}`);
        const destination = g("slug");
        // A link deleted by hand in the KV browser leaves its slug in the
        // index. It is skipped here; the index itself is never rewritten
        // from this page any more, so nothing can drop out of it.
        if (!destination) return null;

        const vid = videoIdOf(slug);
        const yt = (vid && video[vid]) || {};
        const clicks = parseInt(g("clicks") || "0", 10);

        let trend = parseJson(g("daily"));
        if (!trend && clicks > 0) trend = await readTrend(env, slug, days, backfill);

        let meta = {};
        const manual = g("title");
        if (manual) meta = { title: manual };
        else if (vid && yt.title) {
          meta = {
            title: yt.title,
            url: `https://www.youtube.com/watch?v=${vid}`,
            thumb: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          };
        } else if (vid) {
          // A video the API answered for but returned nothing (private or
          // deleted) only gets a cached title, never an oEmbed attempt,
          // which would fail and spend a write caching the miss.
          if (!metaFor.has(vid)) metaFor.set(vid, linkMeta(env, slug, null, vid in video ? null : budget));
          meta = await metaFor.get(vid);
        }

        const revenue = Object.entries(parseJson(g("rev")) || {})
          .map(([currency, amount]) => ({ currency, amount: parseInt(amount, 10) || 0 }))
          .filter((r) => r.amount > 0);

        const site = siteOf(destination);
        const label = labelOf(slug);
        return {
          slug,
          video: vid,
          meta,
          destination,
          site,
          siteName: siteNames.get(site) || site,
          link: `https://${linkHostFor(destination, env, url.hostname)}/v/${slug}`,
          label,
          placement: placementOf(label, destination),
          clicks,
          previews: parseInt(g("prev") || "0", 10),
          signups: parseInt(g("signup") || "0", 10),
          conversions: parseInt(g("conv") || "0", 10),
          revenue,
          daily: days.map((d) => (trend && trend[d]) || 0),
          since: g("first") || null,
          views: yt.views ?? null,
          published: yt.published ? yt.published.slice(0, 10) : null,
          group: groupFor(slug, yt.seconds, g("kind")),
        };
      })
    )
  ).filter(Boolean);

  // One entry per video, with its links under it. A named link (Instagram
  // bio, newsletter) has no video and stands on its own.
  const byKey = new Map();
  for (const l of links) {
    const k = l.video || `named:${l.slug}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(l);
  }

  const videos = [...byKey.entries()].map(([k, set]) => {
    set.sort(
      (a, b) =>
        a.placement.order - b.placement.order ||
        // The original, unlabelled link first.
        (a.label === "" ? -1 : b.label === "" ? 1 : 0) ||
        a.label.localeCompare(b.label)
    );
    const head = set.find((l) => l.meta && l.meta.title) || set[0];
    const firsts = set.map((l) => l.since).filter(Boolean).sort();
    const sum = (f) => set.reduce((n, l) => n + l[f], 0);
    const revenue = {};
    for (const l of set) for (const r of l.revenue) revenue[r.currency] = (revenue[r.currency] || 0) + r.amount;
    const published = set.find((l) => l.published)?.published || null;
    // The base link's group wins, so a kind: override on it applies to
    // the whole video.
    const base = set.find((l) => l.label === "") || set[0];
    return {
      key: k,
      video: base.video,
      title: head.meta.title || base.slug,
      url: head.meta.url || "",
      thumb: head.meta.thumb || "",
      named: !base.video,
      destinationText: base.video ? "" : base.destination.replace(/^https?:\/\//, ""),
      group: base.group,
      views: set.find((l) => l.views !== null)?.views ?? null,
      published,
      since: firsts[0] || null,
      date: published || firsts[0] || null,
      dated: published ? "published" : "first click",
      clicks: sum("clicks"),
      previews: sum("previews"),
      signups: sum("signups"),
      conversions: sum("conversions"),
      revenue: Object.entries(revenue).map(([currency, amount]) => ({ currency, amount })),
      daily: days.map((_, i) => set.reduce((n, l) => n + l.daily[i], 0)),
      links: set,
    };
  });

  // Newest video first. Videos with neither a publish date nor a click
  // yet sit at the bottom.
  videos.sort(
    (a, b) =>
      (b.date || "").localeCompare(a.date || "") ||
      b.clicks - a.clicks ||
      a.key.localeCompare(b.key)
  );

  const defaultDestination =
    env.DEFAULT_DESTINATION || env.FALLBACK_URL || "https://onezine.studio";

  return new Response(
    renderDashboard(videos, links, days, defaultDestination, recovered, choices, key),
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    }
  );
}

function lastDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function esc(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// "2026-08-12" -> "12 Aug 2026". Three kinds of date share this formatter:
//   published    the real YouTube publish date
//   first click  a publish date stood in for by the first click
//   click        the First click column in its own right
function formatSince(iso, kind) {
  if (!iso) {
    return {
      label: "—",
      detail: kind === "click" ? "not yet clicked" : "not live yet",
      title: "",
    };
  }
  const date = new Date(`${iso}T00:00:00Z`);
  const label = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const days = Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
  const detail = days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`;
  const title =
    kind === "published"
      ? `Published on YouTube ${label}`
      : kind === "click"
      ? `First tracked click ${label}`
      : `First click ${label}. No publish date available for this link.`;
  return { label, detail, title };
}

function money(amount, currency) {
  const symbols = { gbp: "£", usd: "$", eur: "€" };
  const value = (amount / 100).toLocaleString("en-GB", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  return `${symbols[currency] || currency.toUpperCase() + " "}${value}`;
}

function sparkline(values) {
  const peak = Math.max(...values, 1);
  return values
    .map((v) => {
      const height = v === 0 ? 2 : Math.max(3, Math.round((v / peak) * 26));
      return `<i style="height:${height}px${v === 0 ? ";opacity:.25" : ""}" title="${v}"></i>`;
    })
    .join("");
}


// Subtotals, shown under the all-time totals. The first row splits by
// format, the second by destination, and the two filter the table
// together. The totals above never change, so the overall picture stays
// on screen whatever is selected.
// Subtotals, shown under the all-time totals. The first row splits by
// format, the second by destination, and the two filter the table
// together. The totals above never change, so the overall picture stays
// on screen whatever is selected.
function groupBand(videos, links, startGroup) {
  const tally = (set) =>
    set.reduce(
      (acc, r) => {
        acc.links += 1;
        acc.videos.add(r.video || r.slug);
        acc.clicks += r.clicks;
        acc.previews += r.previews;
        acc.signups += r.signups;
        acc.conversions += r.conversions;
        for (const { currency, amount } of r.revenue) {
          acc.revenue[currency] = (acc.revenue[currency] || 0) + amount;
        }
        return acc;
      },
      { links: 0, videos: new Set(), clicks: 0, previews: 0, signups: 0, conversions: 0, revenue: {} }
    );

  const card = (dimension, key, label, set, on) => {
    const t = tally(set);
    const money_ =
      Object.entries(t.revenue)
        .map(([c, a]) => money(a, c))
        .join(" ") || "";
    const converted = t.conversions || t.signups;
    const rate_ = t.clicks > 0 ? ((converted / t.clicks) * 100).toFixed(1) + "%" : "—";

    const stats = [`<b>${t.clicks.toLocaleString("en-GB")}</b> clicks`];
    if (t.signups || !t.conversions) {
      stats.push(`<b>${t.signups.toLocaleString("en-GB")}</b> signups`);
    }
    if (t.conversions) {
      stats.push(`<b>${t.conversions.toLocaleString("en-GB")}</b> sales`);
      if (money_) stats.push(`<b>${money_}</b>`);
    }
    const nv = t.videos.size;

    return `<button type="button" class="group" data-dim="${dimension}" data-key="${esc(
      key
    )}"${on ? ' data-on="1"' : ""} aria-pressed="${on}">
        <span class="g-name">${esc(label)}</span>
        <span class="g-count">${nv} ${dimension === "group" && key === "other" ? "item" : "video"}${nv === 1 ? "" : "s"}, ${t.links} link${t.links === 1 ? "" : "s"}</span>
        <span class="g-stats">${stats.join("\n          ")}
          <i>${rate_}</i>
        </span>
      </button>`;
  };

  const formats = [];
  for (const key of ["long", "shorts", "other"]) {
    const set = links.filter((r) => r.group === key);
    if (set.length) formats.push([key, GROUPS[key], set]);
  }

  const bySite = new Map();
  for (const l of links) {
    if (!l.site) continue;
    if (!bySite.has(l.site)) bySite.set(l.site, []);
    bySite.get(l.site).push(l);
  }
  const sites = [...bySite.entries()].sort((a, b) => b[1].length - a[1].length);

  const row = (dimension, label, entries, start) => {
    if (entries.length < 2) return "";
    const all = card(dimension, "all", `All ${label.toLowerCase()}`, links, start === "all");
    const rest = entries.map(([key, name, set]) => card(dimension, key, name, set, start === key));
    return `<div class="groups"><span class="g-axis">${esc(
      label
    )}</span>${all}${rest.join("")}</div>`;
  };

  return (
    row("group", "Formats", formats, startGroup) +
    row(
      "site",
      "Destinations",
      sites.map(([host, set]) => [host, set[0].siteName || host, set]),
      "all"
    )
  );
}

// v29: label suggestions for the create form, per destination. Counts
// the labels on the links already loaded for this page, so it costs no
// KV reads. A link matches a destination ignoring a trailing slash. The
// label a blank box produces (hostLabel, e.g. "project") is left out,
// since leaving the box empty already gives it. Most used first, then
// alphabetical.
function labelSuggestions(links, url) {
  const want = url.replace(/\/+$/, "");
  const skip = hostLabel(url);
  const counts = new Map();
  for (const l of links) {
    if (!l.label || l.label === skip) continue;
    if (l.destination.replace(/\/+$/, "") !== want) continue;
    counts.set(l.label, (counts.get(l.label) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label]) => label);
}

function renderDashboard(videos, links, days, defaultDestination, recovered, choices, key) {
  const totals = links.reduce(
    (acc, r) => {
      acc.clicks += r.clicks;
      acc.conversions += r.conversions;
      acc.previews += r.previews;
      acc.signups += r.signups;
      for (const { currency, amount } of r.revenue) {
        acc.revenue[currency] = (acc.revenue[currency] || 0) + amount;
      }
      return acc;
    },
    { clicks: 0, conversions: 0, previews: 0, signups: 0, revenue: {} }
  );

  const totalRevenue =
    Object.entries(totals.revenue)
      .map(([c, a]) => money(a, c))
      .join("  ") || "—";

  const rate = (c, k) => (k > 0 ? ((c / k) * 100).toFixed(1) + "%" : "—");
  const n = (v) => v.toLocaleString("en-GB");
  const revCell = (rev) =>
    `<td class="num" data-v="${rev.reduce((s, x) => s + x.amount, 0)}">${
      rev.map((x) => money(x.amount, x.currency)).join("<br>") || "—"
    }</td>`;

  // Long form is shown first: Shorts no longer get links, and their old
  // numbers are one click away on the Shorts card.
  const startGroup = videos.some((v) => v.group === "long") ? "long" : "all";

  const linkRow = (l, v) => {
    const pin = l.placement.order === 1;
    const data = {
      c: l.clicks,
      p: l.previews,
      s: l.signups,
      k: l.conversions,
      r: Object.fromEntries(l.revenue.map((x) => [x.currency, x.amount])),
      d: l.daily,
      f: l.since || "",
    };
    return `
      <tr class="lrow" data-site="${esc(l.site)}" data-n="${esc(JSON.stringify(data))}">
        <td class="link">
          <div>
            <span class="place${pin ? " pin" : ""}">${esc(l.placement.name)}</span>
            <span class="to">to ${esc(l.siteName || l.site)}</span>
            <code class="url" title="${esc(l.destination)}">${esc(l.link.replace(/^https:\/\//, ""))}</code>
          </div>
        </td>
        <td class="since"></td>
        <td class="since" title="${esc(formatSince(l.since, "click").title)}">
          ${esc(formatSince(l.since, "click").label)}
          <span>${esc(formatSince(l.since, "click").detail)}</span>
        </td>
        <td class="spark"><div>${sparkline(l.daily)}</div></td>
        <td class="num views"><span>${
          v.views > 0 ? ((l.clicks / v.views) * 100).toFixed(2) + "% CTR" : ""
        }</span></td>
        <td class="num">${n(l.clicks)}</td>
        <td class="num">${n(l.previews)}</td>
        <td class="num">${n(l.signups)}</td>
        <td class="num">${n(l.conversions)}</td>
        <td class="num rate">${rate(l.conversions || l.signups, l.clicks)}</td>
        ${revCell(l.revenue)}
      </tr>`;
  };

  const body = videos.length
    ? videos
        .map((v) => {
          const pub = formatSince(v.date, v.dated);
          const first = formatSince(v.since, "click");
          const nl = v.links.length;
          return `
    <tbody class="video collapsed" data-group="${v.group}" data-views="${v.views ?? ""}"${
            v.group !== startGroup && startGroup !== "all" ? " hidden" : ""
          }>
      <tr class="vrow">
        <td class="link" data-v="${esc(v.title.toLowerCase())}">
          ${
            v.thumb
              ? `<img src="${esc(v.thumb)}" alt="" width="72" height="41" loading="lazy">`
              : `<span class="nothumb"></span>`
          }
          <div>
            ${
              v.url
                ? `<a class="slug" href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.title)}</a>`
                : `<span class="slug">${esc(v.title)}</span>`
            }
            <button type="button" class="toggle" aria-expanded="false">${nl} link${nl === 1 ? "" : "s"}</button>${
              v.destinationText ? `<span class="dest">${esc(v.destinationText)}</span>` : ""
            }
          </div>
        </td>
        <td class="since" data-v="${esc(v.date || "")}" title="${esc(pub.title)}">
          ${esc(pub.label)}
          <span${v.dated === "first click" ? ' class="approx"' : ""}>${esc(pub.detail)}</span>
        </td>
        <td class="since c-first" data-v="${esc(v.since || "")}" title="${esc(first.title)}">
          ${esc(first.label)}
          <span>${esc(first.detail)}</span>
        </td>
        <td class="spark c-spark"><div>${sparkline(v.daily)}</div></td>
        <td class="num views" data-v="${v.views === null ? -1 : v.views}">
          ${v.views === null ? "—" : n(v.views)}
          <span class="c-ctr">${v.views > 0 ? ((v.clicks / v.views) * 100).toFixed(2) + "% CTR" : ""}</span>
        </td>
        <td class="num c-c" data-v="${v.clicks}">${n(v.clicks)}</td>
        <td class="num c-p" data-v="${v.previews}">${n(v.previews)}</td>
        <td class="num c-s" data-v="${v.signups}">${n(v.signups)}</td>
        <td class="num c-k" data-v="${v.conversions}">${n(v.conversions)}</td>
        <td class="num rate c-rate" data-v="${
          v.clicks > 0 ? ((v.conversions || v.signups) / v.clicks) * 100 : -1
        }">${rate(v.conversions || v.signups, v.clicks)}</td>
        ${revCell(v.revenue).replace('class="num"', 'class="num c-r"')}
      </tr>${v.links.map((l) => linkRow(l, v)).join("")}
    </tbody>`;
        })
        .join("")
    : `<tbody><tr><td colspan="11" class="empty">No links yet. Paste a YouTube URL in the box above, or type a name for any other link, to create your first one.</td></tr></tbody>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Link tracker</title>
<style>
  :root {
    --ink: #10131a;
    --paper: #fbfbf9;
    --line: #e2e2dc;
    --muted: #6b7280;
    --live: #2f4bdb;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 40px 24px 80px;
    background: var(--paper); color: var(--ink);
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 1200px; margin: 0 auto; }
  .top {
    display: flex; align-items: center; justify-content: space-between;
    gap: 16px; margin: 0 0 24px;
  }
  h1 {
    font-size: 13px; font-weight: 600; letter-spacing: .12em;
    text-transform: uppercase; color: var(--muted); margin: 0;
  }
  .actions { display: flex; align-items: center; gap: 16px; }
  .actions a {
    font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: .06em; text-transform: uppercase;
    color: var(--muted); text-decoration: none;
  }
  .actions a:hover { color: var(--live); text-decoration: underline; }
  #refresh {
    font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: .06em; text-transform: uppercase;
    color: var(--ink); background: transparent;
    border: 1px solid var(--line); border-radius: 4px;
    padding: 9px 16px; cursor: pointer;
    transition: border-color .15s, color .15s;
  }
  #refresh:hover { border-color: var(--live); color: var(--live); }
  #refresh:focus-visible { outline: 2px solid var(--live); outline-offset: 2px; }
  #refresh[data-busy] { color: var(--muted); border-color: var(--line); cursor: default; }
  .add {
    border: 1px solid var(--line); border-radius: 6px;
    padding: 18px 20px; margin-bottom: 28px; background: #fff;
  }
  .add .fields {
    display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end;
  }
  .add label {
    display: block; font-size: 11px; font-weight: 600; letter-spacing: .1em;
    text-transform: uppercase; color: var(--muted); margin-bottom: 6px;
  }
  .add .f-url { flex: 2 1 320px; }
  .add .f-dest { flex: 1 1 200px; }
  .add select {
    width: 100%; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--ink); background: var(--paper);
    border: 1px solid var(--line); border-radius: 4px;
    padding: 10px 12px; height: 41px; appearance: none;
    background-image: linear-gradient(45deg, transparent 50%, var(--muted) 50%),
      linear-gradient(135deg, var(--muted) 50%, transparent 50%);
    background-position: calc(100% - 16px) 18px, calc(100% - 11px) 18px;
    background-size: 5px 5px, 5px 5px;
    background-repeat: no-repeat;
    padding-right: 32px; cursor: pointer;
  }
  .add select:focus { outline: 2px solid var(--live); outline-offset: -1px; }
  .add #dest-other { margin-top: 8px; }
  .add #dest-other[hidden] { display: none; }
  .add .f-label { flex: 0 1 130px; }
  .add label span { text-transform: none; letter-spacing: 0; opacity: .7; }
  .add input {
    width: 100%; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--ink); background: var(--paper);
    border: 1px solid var(--line); border-radius: 4px;
    padding: 10px 12px;
  }
  .add input:focus { outline: 2px solid var(--live); outline-offset: -1px; }
  /* v30: the Label box's own suggestion dropdown */
  .add .combo { position: relative; }
  .add .combo input { padding-right: 32px; }
  .add .combo-clear {
    position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
    width: 24px; height: 24px; padding: 0;
    font: 18px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: 0; text-transform: none;
    color: var(--muted); background: transparent; border: 0; border-radius: 4px;
  }
  .add .combo-clear:hover { color: var(--ink); background: #f0f0ea; }
  .add .combo-clear[hidden] { display: none; }
  .add .combo-list {
    position: absolute; left: 0; top: calc(100% + 4px); z-index: 20;
    min-width: 100%; max-height: 240px; overflow-y: auto;
    margin: 0; padding: 4px; list-style: none;
    font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--ink); background: var(--paper);
    border: 1px solid var(--line); border-radius: 4px;
    box-shadow: 0 6px 18px rgba(16, 19, 26, .08);
  }
  .add .combo-list[hidden] { display: none; }
  .add .combo-list li {
    padding: 7px 10px; border-radius: 3px; cursor: pointer; white-space: nowrap;
  }
  .add .combo-list li[aria-selected="true"] { background: #f0f0ea; }
  .add .combo-list li:hover { background: #f0f0ea; }
  .add .combo-list li.hint { color: var(--muted); cursor: default; background: transparent; }
  .add button {
    font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: .06em; text-transform: uppercase;
    color: #fff; background: var(--ink);
    border: 1px solid var(--ink); border-radius: 4px;
    padding: 12px 22px; cursor: pointer; white-space: nowrap;
  }
  .add button:hover { background: var(--live); border-color: var(--live); }
  .add button:focus-visible { outline: 2px solid var(--live); outline-offset: 2px; }
  .add button[disabled] {
    background: var(--muted); border-color: var(--muted); cursor: default;
  }
  .add .result { margin: 14px 0 0; font-size: 14px; display: none; }
  .add .result[data-show] { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .add .result.error { color: #b02a2a; }
  .add .result code {
    font-size: 14px; background: #f0f0ea; padding: 5px 9px;
    user-select: all; -webkit-user-select: all;
  }
  .add .result button {
    padding: 7px 14px; color: var(--ink); background: transparent;
    border-color: var(--line);
  }
  .add .result button:hover { color: #fff; }
  .add .note { margin: 10px 0 0; font-size: 12px; color: var(--muted); }
  .groups {
    display: flex; flex-wrap: wrap; align-items: stretch; gap: 10px;
    margin: 20px 0 0;
  }
  .groups:last-of-type { margin-bottom: 4px; }
  .g-axis {
    flex: 0 0 100%; font-size: 11px; font-weight: 600; letter-spacing: .1em;
    text-transform: uppercase; color: var(--muted); margin-bottom: 2px;
  }
  .group {
    flex: 1 1 200px; text-align: left; cursor: pointer;
    background: transparent; border: 1px solid var(--line);
    border-radius: 5px; padding: 12px 14px;
    font: inherit; color: var(--ink);
    transition: border-color .15s, background .15s;
  }
  .group:hover { border-color: var(--ink); }
  .group:focus-visible { outline: 2px solid var(--live); outline-offset: 2px; }
  .group[data-on] {
    border-color: var(--ink); background: #fff;
    box-shadow: inset 0 0 0 1px var(--ink);
  }
  .g-name {
    display: block; font-size: 11px; font-weight: 600;
    letter-spacing: .1em; text-transform: uppercase; color: var(--muted);
  }
  .group[data-on] .g-name { color: var(--live); }
  .g-count { display: block; font-size: 12px; color: var(--muted); margin-top: 3px; }
  .g-stats {
    display: block; margin-top: 8px; font-size: 12px; color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .g-stats b {
    font: 500 16px/1.2 ui-monospace, "SF Mono", Menlo, monospace;
    color: var(--ink); margin-right: 3px;
  }
  .g-stats b:not(:first-child) { margin-left: 10px; }
  .g-stats i { font-style: normal; color: var(--live); margin-left: 10px; }
  .totals {
    display: flex; flex-wrap: wrap; gap: 40px;
    padding-bottom: 28px; margin-bottom: 8px;
    border-bottom: 2px solid var(--ink);
  }
  .totals div span {
    display: block; font-size: 11px; letter-spacing: .1em;
    text-transform: uppercase; color: var(--muted); margin-bottom: 6px;
  }
  .totals div strong {
    font: 500 30px/1 ui-monospace, "SF Mono", Menlo, monospace;
    letter-spacing: -.02em;
  }
  table { width: 100%; border-collapse: collapse; }
  th {
    text-align: left; font-size: 11px; font-weight: 600;
    letter-spacing: .1em; text-transform: uppercase; color: var(--muted);
    padding: 16px 12px; border-bottom: 1px solid var(--line);
  }
  th[data-col] {
    cursor: pointer; user-select: none; -webkit-user-select: none;
  }
  th[data-col]:hover { color: var(--ink); }
  th[data-col]::after {
    content: ""; display: inline-block; width: 0; height: 0;
    margin-left: 6px; vertical-align: middle; opacity: 0;
    border-left: 4px solid transparent; border-right: 4px solid transparent;
  }
  th[data-active]::after { opacity: 1; }
  th[data-active="desc"]::after { border-top: 5px solid currentColor; }
  th[data-active="asc"]::after { border-bottom: 5px solid currentColor; }
  th[data-active] { color: var(--live); }
  th.num, td.num { text-align: right; }
  td {
    padding: 14px 12px; border-bottom: 1px solid var(--line);
    vertical-align: middle;
  }
  td.num {
    font: 400 15px/1.4 ui-monospace, "SF Mono", Menlo, monospace;
    font-variant-numeric: tabular-nums;
  }
  td.rate { color: var(--live); }
  th:first-child, td:first-child { padding-left: 0; }
  th:last-child, td:last-child { padding-right: 0; }
  td.link { display: flex; align-items: center; gap: 12px; }
  td.link img {
    flex: none; width: 72px; height: 41px; object-fit: cover;
    border-radius: 3px; background: #e8e8e2;
  }
  td.link > div { min-width: 0; }
  .slug { display: block; font-weight: 600; }
  a.slug { color: var(--ink); text-decoration: none; }
  a.slug:hover { color: var(--live); text-decoration: underline; }
  a.slug:focus-visible { outline: 2px solid var(--live); outline-offset: 2px; }
  .dest {
    display: block; font-size: 12px; color: var(--muted);
    margin-top: 2px; word-break: break-all;
  }
  .dest b { color: var(--live); font-weight: 600; }
  td.views span {
    display: block; font-size: 12px; color: var(--muted); margin-top: 2px;
    white-space: nowrap;
  }
  td.since {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  td.since span {
    display: block; font-size: 12px; color: var(--muted); margin-top: 2px;
  }
  td.since span.approx { opacity: .55; font-style: italic; }
  .spark div {
    display: flex; align-items: flex-end; gap: 2px; height: 26px;
  }
  .spark i {
    display: block; width: 5px; background: var(--ink); border-radius: 1px;
  }
  .empty { color: var(--muted); padding: 40px 0; text-align: center; }
  code {
    font: 13px ui-monospace, Menlo, monospace;
    background: #f0f0ea; padding: 1px 5px; border-radius: 3px;
  }
  footer {
    margin-top: 28px; font-size: 12px; color: var(--muted);
  }
  @media (max-width: 640px) {
    .spark, th.spark, .since, th.since { display: none; }
    .totals { gap: 24px; }
    .totals div strong { font-size: 22px; }
  }
  /* v26: one entry per video, its links underneath */
  tbody.video { border-bottom: 1px solid var(--line); }
  tbody.video td { border-bottom: none; }
  tr.vrow td { padding-top: 16px; padding-bottom: 10px; }
  tr.lrow td {
    padding-top: 5px; padding-bottom: 5px; font-size: 13px;
  }
  tr.lrow:last-child td { padding-bottom: 14px; }
  tr.lrow td.num { font-size: 13px; color: #3b4150; }
  tr.lrow td.link { padding-left: 84px; }
  th:first-child { min-width: 280px; }
  .place, .to { white-space: nowrap; }
  tr.lrow .spark i { background: #9aa1ad; }
  tr.lrow .spark div { height: 16px; }
  tr.lrow td.since { font-size: 12px; color: var(--muted); }
  tr.lrow td.since span { display: inline; margin-left: 4px; }
  tbody.video.collapsed tr.lrow { display: none; }
  .place {
    font-weight: 600; font-size: 12px; color: var(--live);
  }
  .place.pin { color: #8a5a00; }
  .to { font-size: 12px; color: var(--muted); margin-left: 4px; }
  code.url {
    display: block; font-size: 11px; background: none; padding: 0;
    color: var(--muted); margin-top: 1px; word-break: break-all;
  }
  .toggle {
    font: 600 11px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--muted); background: transparent; border: 0; padding: 4px 0 0;
    cursor: pointer; letter-spacing: .03em;
  }
  .toggle::before { content: "▾ "; }
  tbody.video.collapsed .toggle::before { content: "▸ "; }
  .toggle:hover { color: var(--live); }
  .nothumb {
    flex: none; width: 72px; height: 41px; border-radius: 3px; background: #e8e8e2;
  }
  .tools {
    display: flex; flex-wrap: wrap; gap: 12px; align-items: center;
    margin: 22px 0 4px;
  }
  .tools input {
    flex: 1 1 260px; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--ink); background: #fff; border: 1px solid var(--line);
    border-radius: 4px; padding: 9px 12px;
  }
  .tools button {
    font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: .06em; text-transform: uppercase; color: var(--ink);
    background: transparent; border: 1px solid var(--line); border-radius: 4px;
    padding: 10px 14px; cursor: pointer;
  }
  .tools button:hover { border-color: var(--live); color: var(--live); }
  .tools .count { font-size: 12px; color: var(--muted); }
  @media (max-width: 640px) {
    tr.lrow td.link { padding-left: 0; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <h1>OneZine Link tracker</h1>
    <div class="actions">
      <a id="hits" href="/hits?key=${encodeURIComponent(key)}">Recent hits</a>
      <button type="button" id="refresh">Refresh</button>
    </div>
  </header>

  <section class="add">
    <div class="fields">
      <div class="f-url">
        <label for="yt">YouTube link or name</label>
        <input id="yt" type="text" spellcheck="false"
               placeholder="Paste a video URL, or type e.g. Instagram Gardian" autocomplete="off">
      </div>
      <div class="f-dest">
        <label for="dest">Destination</label>
        <select id="dest">
          ${(choices.length ? choices : [{ name: siteOf(defaultDestination) || "Default", url: defaultDestination }])
            .map(
              (d) =>
                `<option value="${esc(d.url)}" data-labels="${esc(labelSuggestions(links, d.url).join(","))}" data-default="${esc(hostLabel(d.url))}">${esc(d.name)}</option>`
            )
            .join("")}
          <option value="__other">Other…</option>
        </select>
        <input id="dest-other" type="url" spellcheck="false" hidden
               placeholder="https://..." autocomplete="off">
      </div>
      <div class="f-label">
        <label for="label" id="label-name">Label <span>optional</span></label>
        <div class="combo">
          <input id="label" type="text" spellcheck="false"
                 placeholder="pin" autocomplete="off"
                 role="combobox" aria-autocomplete="list" aria-expanded="false"
                 aria-controls="label-list">
          <button type="button" class="combo-clear" id="label-clear"
                  aria-label="Clear label" hidden>×</button>
          <ul class="combo-list" id="label-list" role="listbox"
              aria-labelledby="label-name" hidden></ul>
        </div>
      </div>
      <button type="button" id="create">Create link</button>
    </div>
    <p class="result" id="result"></p>
    <p class="note">Paste a YouTube watch, share, Shorts or Live URL and the title fills itself in. For an Instagram bio, Facebook page or newsletter, type a name instead and it becomes the link. To put a second link in the same description, paste the same video again and pick the other destination; it is tracked separately, on that site's own hostname. A label creates a separate link for another placement, such as pin for a pinned comment. A new link can take up to a minute to go live everywhere, so create it before you publish.</p>
  </section>

  <div class="totals">
    <div><span>Clicks</span><strong>${n(totals.clicks)}</strong></div>
    <div><span>Previews</span><strong>${n(totals.previews)}</strong></div>
    <div><span>Signups</span><strong>${n(totals.signups)}</strong></div>
    <div><span>Sales</span><strong>${n(totals.conversions)}</strong></div>
    <div><span>Conversion</span><strong>${rate(totals.conversions, totals.clicks)}</strong></div>
    <div><span>Revenue</span><strong>${totalRevenue}</strong></div>
  </div>

  ${groupBand(videos, links, startGroup)}

  <div class="tools">
    <input id="search" type="search" placeholder="Find a video by title" autocomplete="off">
    <button type="button" id="fold">Show links</button>
    <span class="count" id="count"></span>
  </div>

  <table>
    <thead>
      <tr>
        <th data-col="0" data-type="text">Video and its links</th>
        <th class="since" data-col="1" data-type="text" data-active="desc">Published</th>
        <th class="since" data-col="2" data-type="text">First click</th>
        <th class="spark">Daily trend<br>(${days.length} days)</th>
        <th class="num" data-col="4" data-type="num">Views</th>
        <th class="num" data-col="5" data-type="num">Clicks</th>
        <th class="num" data-col="6" data-type="num">Previews</th>
        <th class="num" data-col="7" data-type="num">Signups</th>
        <th class="num" data-col="8" data-type="num">Sales</th>
        <th class="num" data-col="9" data-type="num">Rate</th>
        <th class="num" data-col="10" data-type="num">Revenue</th>
      </tr>
    </thead>
    ${body}
  </table>

  <footer>${
    recovered > 0
      ? `${recovered} link${recovered === 1 ? " was" : "s were"} missing from the index and ${recovered === 1 ? "has" : "have"} been added back, with ${recovered === 1 ? "its" : "their"} history. `
      : ""
  }Every link is listed, ${videos.length} videos and other links with ${links.length} links between them. Each video shows its totals on the first line and each of its links underneath: Description for the links in the description, Pinned comment for the ~pin and ~projectpin links. Rate is sales per click, or signups per click for a site that only reports signups. Clicks, previews, signups, sales and revenue are all-time totals; only the trend column is limited to ${days.length} days. Revenue is the full checkout total, including shipping and extra copies. View counts refresh every six hours; CTR is clicks divided by views. Published is the date YouTube made the video public; a greyed age means no publish date was available and the first click is shown instead. Link-preview crawlers are excluded from clicks. Dates are UTC. Shorts and long form are told apart by video length, with three minutes as the cutoff; set kind:{slug} in KV to long, shorts or other to override one by hand. Signups are reported by the destination site itself. The format and destination cards filter the table and combine; picking a destination shows only that site's links and recounts each video for it. The figures at the top always cover every link.</footer>
</div>

<script>
// Create a tracked link. The dashboard key is already in this page's URL,
// so the form reuses it rather than asking for anything.
(function () {
  var input = document.getElementById('yt');
  var dest = document.getElementById('dest');
  var other = document.getElementById('dest-other');

  // "Other" reveals a box for a one-off destination. Everything else is a
  // straight choice, so a link to a known site is two clicks and a paste.
  function chosenDestination() {
    if (!dest) return '';
    return dest.value === '__other' ? (other ? other.value : '') : dest.value;
  }
  if (dest && other) {
    dest.addEventListener('change', function () {
      other.hidden = dest.value !== '__other';
      if (!other.hidden) other.focus();
    });
  }

  // v29/v30: the Label box suggests labels already used on links to the
  // selected destination (from the option's data-labels, most used
  // first). v30 draws its own dropdown instead of a browser datalist.
  // Opening shows the full list; typing filters it. "Other…" has none.
  var list = document.getElementById('label-list');
  var clearBtn = document.getElementById('label-clear');
  var labelInput = document.getElementById('label');
  var active = -1;     // index of the highlighted option, -1 for none
  var filtering = false; // true once the user types; opening shows all

  function labelsForDest() {
    var opt = dest && dest.options[dest.selectedIndex];
    if (!opt || opt.value === '__other') return [];
    return (opt.getAttribute('data-labels') || '').split(',').filter(Boolean);
  }
  function optionItems() {
    return list ? list.querySelectorAll('li[role="option"]:not(.hint)') : [];
  }
  function setActive(i) {
    var items = optionItems();
    active = items.length ? Math.max(-1, Math.min(i, items.length - 1)) : -1;
    for (var k = 0; k < items.length; k++) {
      items[k].setAttribute('aria-selected', k === active ? 'true' : 'false');
    }
    if (active >= 0) {
      labelInput.setAttribute('aria-activedescendant', items[active].id);
      if (items[active].scrollIntoView) items[active].scrollIntoView({ block: 'nearest' });
    } else {
      labelInput.removeAttribute('aria-activedescendant');
    }
  }
  function closeList() {
    if (!list) return;
    list.hidden = true;
    labelInput.setAttribute('aria-expanded', 'false');
    labelInput.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function openList() {
    if (!list) return;
    var all = labelsForDest();
    var typed = labelInput.value.trim().toLowerCase();
    if (!all.length && !typed) { closeList(); return; }
    if (dest && dest.value === '__other') { closeList(); return; }
    var shown = filtering && typed
      ? all.filter(function (l) { return l.toLowerCase().indexOf(typed) >= 0; })
      : all;
    list.textContent = '';
    shown.forEach(function (l, i) {
      var li = document.createElement('li');
      li.id = 'label-opt-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.textContent = l;
      li.addEventListener('mousedown', function (e) {
        e.preventDefault(); // keep focus in the box
        pickLabel(l);
      });
      list.appendChild(li);
    });
    if (!shown.length) {
      var hint = document.createElement('li');
      hint.className = 'hint';
      hint.setAttribute('role', 'option');
      hint.setAttribute('aria-disabled', 'true');
      hint.textContent = 'New label';
      list.appendChild(hint);
    }
    list.hidden = false;
    labelInput.setAttribute('aria-expanded', 'true');
    setActive(-1);
  }
  function updateClear() {
    if (clearBtn) clearBtn.hidden = !labelInput.value;
  }
  function pickLabel(l) {
    labelInput.value = l;
    filtering = false;
    updateClear();
    closeList();
  }
  // Called after the data changes (destination switched, label created).
  function fillSuggestions() {
    if (list && !list.hidden) openList();
  }

  if (labelInput && list) {
    labelInput.addEventListener('focus', function () { filtering = false; openList(); });
    labelInput.addEventListener('click', function () {
      if (list.hidden) { filtering = false; openList(); }
    });
    labelInput.addEventListener('input', function () {
      filtering = true; updateClear(); openList();
    });
    labelInput.addEventListener('blur', closeList);
    // Registered before the form's Enter-to-submit handler, so picking
    // with Enter can stop it from submitting.
    labelInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) { filtering = false; openList(); }
        var n = optionItems().length;
        if (!n) return;
        if (e.key === 'ArrowDown') setActive(active < n - 1 ? active + 1 : 0);
        else setActive(active > 0 ? active - 1 : n - 1);
      } else if (e.key === 'Enter' && !list.hidden && active >= 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pickLabel(optionItems()[active].textContent);
      } else if (e.key === 'Escape' && !list.hidden) {
        e.preventDefault();
        closeList();
      } else if (e.key === 'Tab') {
        closeList();
      }
    });
    document.addEventListener('mousedown', function (e) {
      if (!labelInput.parentNode.contains(e.target)) closeList();
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    clearBtn.addEventListener('click', function () {
      labelInput.value = '';
      updateClear();
      filtering = false;
      labelInput.focus();
      openList();
    });
  }
  // A label the new destination doesn't use is cleared, so a leftover
  // such as projectpin can't hide OneZine's list. One used on both stays.
  if (dest) dest.addEventListener('change', function () {
    if (labelInput && labelInput.value &&
        labelsForDest().indexOf(labelInput.value.trim()) < 0) {
      labelInput.value = '';
    }
    filtering = false;
    updateClear();
    fillSuggestions();
  });
  var label = document.getElementById('label');
  var button = document.getElementById('create');
  var result = document.getElementById('result');
  if (!input || !button || !result) return;

  var key = new URLSearchParams(location.search).get('key') || '';

  function show(message, isError, link) {
    result.className = 'result' + (isError ? ' error' : '');
    result.setAttribute('data-show', '1');
    result.textContent = '';

    var label = document.createElement('span');
    label.textContent = message;
    result.appendChild(label);

    if (!link) return;

    var code = document.createElement('code');
    code.textContent = link;
    result.appendChild(code);

    var copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'Copy';
    copy.addEventListener('click', function () {
      navigator.clipboard.writeText(link).then(function () {
        copy.textContent = 'Copied';
        setTimeout(function () { copy.textContent = 'Copy'; }, 1600);
      });
    });
    result.appendChild(copy);
  }

  function submit() {
    if (!input.value.trim()) { input.focus(); return; }
    button.disabled = true;
    button.textContent = 'Creating';

    fetch('/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: key,
        url: input.value,
        destination: chosenDestination(),
        label: label ? label.value : ''
      })
    })
      .then(function (res) {
        return res.json().catch(function () { return { error: 'Unexpected response.' }; });
      })
      .then(function (data) {
        if (!data.ok) { show(data.error || 'Could not create that link.', true); return; }
        var note;
        if (data.existing) {
          note = 'Already tracked, same destination:';
        } else if (data.label) {
          note = 'Second link for this video:';
        } else {
          note = (data.title ? 'Added ' + data.title : 'Link created') + ':';
        }
        show(note, false, data.link);
        // v29: a label typed here joins the suggestions straight away,
        // without waiting for the next page load.
        var typed = label && label.value.trim();
        var opt = dest && dest.options[dest.selectedIndex];
        if (typed && data.label && opt && opt.value !== '__other' &&
            data.label !== opt.getAttribute('data-default')) {
          var have = (opt.getAttribute('data-labels') || '').split(',').filter(Boolean);
          if (have.indexOf(data.label) < 0) {
            have.push(data.label);
            opt.setAttribute('data-labels', have.join(','));
            fillSuggestions();
          }
        }
        if (!data.existing) {
          input.value = '';
          if (label) label.value = '';
          updateClear();
        }
      })
      .catch(function () { show('Network error. Try again.', true); })
      .then(function () {
        button.disabled = false;
        button.textContent = 'Create link';
      });
  }

  button.addEventListener('click', submit);
  [input, other, label].forEach(function (field) {
    if (!field) return;
    field.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });
  });
})();

// Filters, search and folding. Every video is a tbody: its first row holds
// the video's totals, the rows under it its links. A destination filter
// hides the other sites' links and recounts the video from what is left,
// so the numbers on a video always match the links shown under it.
(function () {
  var table = document.querySelector('table');
  if (!table) return;
  var groups = Array.prototype.slice.call(table.querySelectorAll('tbody.video'));
  var buttons = Array.prototype.slice.call(document.querySelectorAll('.group'));
  var search = document.getElementById('search');
  var fold = document.getElementById('fold');
  var count = document.getElementById('count');
  var active = { group: '${startGroup}', site: 'all' };
  var symbols = { gbp: '£', usd: '$', eur: '€' };

  function fmt(v) { return v.toLocaleString('en-GB'); }
  function money(amount, currency) {
    return (symbols[currency] || currency.toUpperCase() + ' ') +
      (amount / 100).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  }
  function spark(values) {
    var peak = Math.max.apply(null, values.concat([1]));
    return values.map(function (v) {
      var h = v === 0 ? 2 : Math.max(3, Math.round((v / peak) * 26));
      return '<i style="height:' + h + 'px' + (v === 0 ? ';opacity:.25' : '') + '" title="' + v + '"></i>';
    }).join('');
  }
  function since(iso) {
    if (!iso) return { label: '—', detail: 'not yet clicked' };
    var d = new Date(iso + 'T00:00:00Z');
    var days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
    return {
      label: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      detail: days === 0 ? 'today' : days === 1 ? '1 day' : days + ' days'
    };
  }
  function set(cell, value, html) {
    if (!cell) return;
    cell.setAttribute('data-v', value);
    cell.innerHTML = html;
  }

  function recount(tbody, rows) {
    var head = tbody.querySelector('tr.vrow');
    var t = { c: 0, p: 0, s: 0, k: 0, r: {}, d: null, f: '' };
    rows.forEach(function (row) {
      var x = JSON.parse(row.getAttribute('data-n'));
      t.c += x.c; t.p += x.p; t.s += x.s; t.k += x.k;
      Object.keys(x.r).forEach(function (cur) { t.r[cur] = (t.r[cur] || 0) + x.r[cur]; });
      t.d = t.d ? t.d.map(function (v, i) { return v + x.d[i]; }) : x.d.slice();
      if (x.f && (!t.f || x.f < t.f)) t.f = x.f;
    });
    var views = parseInt(tbody.getAttribute('data-views'), 10);
    set(head.querySelector('.c-c'), t.c, fmt(t.c));
    set(head.querySelector('.c-p'), t.p, fmt(t.p));
    set(head.querySelector('.c-s'), t.s, fmt(t.s));
    set(head.querySelector('.c-k'), t.k, fmt(t.k));
    var conv = t.k || t.s;
    set(head.querySelector('.c-rate'), t.c > 0 ? (conv / t.c) * 100 : -1,
      t.c > 0 ? ((conv / t.c) * 100).toFixed(1) + '%' : '—');
    var tg = head.querySelector('.toggle');
    if (tg) tg.textContent = rows.length + (rows.length === 1 ? ' link' : ' links');
    var rev = Object.keys(t.r).filter(function (c) { return t.r[c] > 0; });
    set(head.querySelector('.c-r'), rev.reduce(function (n, c) { return n + t.r[c]; }, 0),
      rev.map(function (c) { return money(t.r[c], c); }).join('<br>') || '—');
    var f = since(t.f);
    set(head.querySelector('.c-first'), t.f, f.label + '<span>' + f.detail + '</span>');
    var sp = head.querySelector('.c-spark div');
    if (sp && t.d) sp.innerHTML = spark(t.d);
    var ctr = head.querySelector('.c-ctr');
    if (ctr) ctr.textContent = views > 0 ? ((t.c / views) * 100).toFixed(2) + '% CTR' : '';
  }

  function apply() {
    var q = search ? search.value.trim().toLowerCase() : '';
    var shown = 0;
    groups.forEach(function (tbody) {
      var okGroup = active.group === 'all' || tbody.getAttribute('data-group') === active.group;
      var title = tbody.querySelector('td.link').getAttribute('data-v') || '';
      var okText = !q || title.indexOf(q) !== -1;
      var rows = Array.prototype.slice.call(tbody.querySelectorAll('tr.lrow'));
      var keep = rows.filter(function (row) {
        return active.site === 'all' || row.getAttribute('data-site') === active.site;
      });
      rows.forEach(function (row) { row.hidden = keep.indexOf(row) === -1; });
      var visible = okGroup && okText && keep.length > 0;
      tbody.hidden = !visible;
      if (visible) { shown++; recount(tbody, keep); }
    });
    if (count) count.textContent = shown + ' shown';
  }

  buttons.forEach(function (button) {
    button.addEventListener('click', function () {
      var dimension = button.getAttribute('data-dim');
      active[dimension] = button.getAttribute('data-key');
      buttons.forEach(function (other) {
        if (other.getAttribute('data-dim') !== dimension) return;
        var on = other === button;
        other.setAttribute('aria-pressed', on ? 'true' : 'false');
        if (on) other.setAttribute('data-on', '1');
        else other.removeAttribute('data-on');
      });
      apply();
    });
  });
  if (search) search.addEventListener('input', apply);

  groups.forEach(function (tbody) {
    var t = tbody.querySelector('.toggle');
    if (!t) return;
    t.addEventListener('click', function () {
      var c = tbody.classList.toggle('collapsed');
      t.setAttribute('aria-expanded', c ? 'false' : 'true');
    });
  });
  if (fold) {
    fold.addEventListener('click', function () {
      var hide = fold.textContent === 'Hide links';
      groups.forEach(function (tbody) {
        tbody.classList.toggle('collapsed', hide);
        var t = tbody.querySelector('.toggle');
        if (t) t.setAttribute('aria-expanded', hide ? 'false' : 'true');
      });
      fold.textContent = hide ? 'Show links' : 'Hide links';
    });
  }

  apply();
})();

// Refresh. The page is served no-store, so a plain reload always fetches
// fresh counts rather than anything the browser held on to.
(function () {
  var button = document.getElementById('refresh');
  if (!button) return;
  button.addEventListener('click', function () {
    button.setAttribute('data-busy', '1');
    button.textContent = 'Refreshing';
    location.reload();
  });
})();

// Column sorting. Sorts whole videos, by the figure on each video's first
// row, so a video's links always stay with it.
(function () {
  var table = document.querySelector('table');
  var heads = Array.prototype.slice.call(table.querySelectorAll('th[data-col]'));
  var active = { col: 1, dir: -1 };

  function value(tbody, index) {
    var row = tbody.querySelector('tr.vrow');
    var cell = row && row.children[index];
    if (!cell) return '';
    var raw = cell.getAttribute('data-v');
    return raw === null ? cell.textContent.trim() : raw;
  }

  function apply(index, dir, numeric) {
    var groups = Array.prototype.slice.call(table.querySelectorAll('tbody.video'));
    if (groups.length < 2) return;
    groups.sort(function (a, b) {
      var x = value(a, index);
      var y = value(b, index);
      if (numeric) return ((parseFloat(x) || 0) - (parseFloat(y) || 0)) * dir;
      if (x === '' && y !== '') return 1;
      if (y === '' && x !== '') return -1;
      return x.localeCompare(y) * dir;
    });
    groups.forEach(function (g) { table.appendChild(g); });
  }

  heads.forEach(function (head) {
    head.addEventListener('click', function () {
      var index = parseInt(head.getAttribute('data-col'), 10);
      var numeric = head.getAttribute('data-type') === 'num';
      var dir = active.col === index && active.dir === -1 ? 1 : -1;
      active = { col: index, dir: dir };
      heads.forEach(function (other) { other.removeAttribute('data-active'); });
      head.setAttribute('data-active', dir === -1 ? 'desc' : 'asc');
      apply(index, dir, numeric);
    });
  });
})();
</script>
</body>
</html>`;
}

