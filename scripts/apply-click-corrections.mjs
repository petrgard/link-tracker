#!/usr/bin/env node
// Removes link-check clicks from production KV, per data/corrections-2026-12-10.json.
// One-off data job, December 2026. See data/README.md and the Aftermath section of
// docs/incidents/2026-12-10-kv-write-limit-and-link-check-clicks.md.
//
//   node scripts/apply-click-corrections.mjs --max-deletes 850 --max-writes 60   # run 1
//   node scripts/apply-click-corrections.mjs --max-deletes 400 --max-writes 60   # run 2
//   node scripts/apply-click-corrections.mjs --verify-only
//
// Options:
//   --max-deletes N   KV deletes this run may use (default 0)
//   --max-writes N    KV writes this run may use (default 0)
//   --dry-run         read and plan only: change nothing, save no files
//   --verify-only     re-read the sample and the cXmD9TIsMuI links, change nothing
//   --verify-all      with --verify-only: re-read every finished slug, not a sample
//   --local DIR       work on a local KV persisted in DIR (for testing), not production
//   --data DIR        where the data files live (default: data/)
//
// Rule, per slug, on values re-read just before changing it:
//   daily[day] -= min(daily[day], remove[day]), only for the days in the file
//   (all 1-10 December 2026); days that reach 0 are dropped.
//   clicks = max(0, clicks - total removed)
//   clicks 0  -> delete clicks:, daily:, first: (those that exist); no zeros written
//   otherwise -> put daily: and clicks:; first: moves to the earliest remaining day
//                only if it is 2026-12-01 or later and that day is gone from daily
// Only clicks:, daily: and first: keys are ever touched. A slug is either all
// deletes or all puts, each sent in one wrangler call, so it is never half done.
//
// Order: slugs that keep some clicks first, then slugs that go to zero.
// Resumable: finished slugs are listed in the progress file and skipped.
// A batch is recorded as "pending" before it is applied; the next run checks
// pending slugs against KV before doing anything else, so a crash between
// applying and recording can't subtract twice.
// Stops cleanly, between slugs, when the next slug would exceed a budget.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const ACCOUNT = "925db40ae4f7ede5300b1187c435fd80";
const NAMESPACE = "398ce8bed4514b59aa322cec8f17c51a";
const WINDOW_START = "2026-12-01";
const WINDOW_END = "2026-12-10";
const SPECIAL = "cXmD9TIsMuI";
// KV reads can be served from a cache for up to 60 s after a change, so a
// verify straight after a run waits this long after the last change.
const KV_CACHE_MS = 65_000;
const BATCH = 30; // slugs per re-read and apply (90 keys, under bulk get's 100)

// ── arguments ─────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const known = ["--max-deletes", "--max-writes", "--dry-run", "--verify-only", "--verify-all", "--local", "--data"];
for (let i = 0; i < args.length; i++) {
  if (!known.includes(args[i])) die(`unknown argument ${args[i]}`);
  if (["--max-deletes", "--max-writes", "--local", "--data"].includes(args[i])) i++;
}
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const flag = (name) => args.includes(name);
const maxDeletes = Number(opt("--max-deletes", "0"));
const maxWrites = Number(opt("--max-writes", "0"));
const dryRun = flag("--dry-run");
const verifyOnly = flag("--verify-only");
const verifyAll = flag("--verify-all");
const localDir = opt("--local", null);
const dataDir = resolve(opt("--data", "data"));
if (!Number.isInteger(maxDeletes) || !Number.isInteger(maxWrites) || maxDeletes < 0 || maxWrites < 0) {
  die("--max-deletes and --max-writes must be whole numbers >= 0");
}

const CORRECTIONS = join(dataDir, "corrections-2026-12-10.json");
const BACKUP = join(dataDir, "backup-before-corrections-2026-12-10.json");
const PROGRESS = join(dataDir, "corrections-progress-2026-12-10.json");

function die(msg) {
  console.error(`STOP: ${msg}`);
  process.exit(1);
}

// ── wrangler ──────────────────────────────────────────────────────────
const target = localDir
  ? ["--local", "--persist-to", resolve(localDir), "--namespace-id", NAMESPACE]
  : ["--remote", "--namespace-id", NAMESPACE];
const tmp = mkdtempSync(join(tmpdir(), "kvfix-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let tmpN = 0;

function wrangler(argv) {
  return execFileSync("npx", ["wrangler", ...argv], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
  });
}

function tmpJson(value) {
  const f = join(tmp, `${++tmpN}.json`);
  writeFileSync(f, JSON.stringify(value));
  return f;
}

// key -> string value, or null when the key doesn't exist
function bulkGet(keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const raw = wrangler(["kv", "bulk", "get", tmpJson(chunk), ...target]);
    const parsed = JSON.parse(raw.slice(raw.indexOf("{")));
    for (const k of chunk) {
      if (!(k in parsed)) throw new Error(`bulk get returned no entry for ${k}`);
      const v = parsed[k];
      out[k] = v == null ? null : typeof v === "string" ? v : v.value ?? null;
    }
  }
  return out;
}

function bulkDelete(keys) {
  if (keys.length) wrangler(["kv", "bulk", "delete", tmpJson(keys), "--force", ...target]);
}

function bulkPut(pairs) {
  if (pairs.length) wrangler(["kv", "bulk", "put", tmpJson(pairs), ...target]);
}

const keysOf = (slug) => [`clicks:${slug}`, `daily:${slug}`, `first:${slug}`];
const valuesOf = (slug, cur) => ({
  clicks: cur[`clicks:${slug}`], daily: cur[`daily:${slug}`], first: cur[`first:${slug}`],
});
const parseDaily = (raw, slug) => {
  if (raw == null) return {};
  try { return JSON.parse(raw); } catch { throw new Error(`daily:${slug} is not JSON`); }
};
const num = (v) => parseInt(v ?? "0", 10) || 0;
const inWindow = (d) => d >= WINDOW_START && d <= WINDOW_END;

// ── the rule ──────────────────────────────────────────────────────────
function plan(slug, remove, cur) {
  const before = valuesOf(slug, cur);
  const clicks = num(before.clicks);
  const daily = parseDaily(before.daily, slug);

  const newDaily = { ...daily };
  let removed = 0;
  for (const [day, n] of Object.entries(remove)) {
    const have = num(newDaily[day]);
    const take = Math.min(have, n);
    if (!take) continue;
    removed += take;
    if (have - take > 0) newDaily[day] = have - take;
    else delete newDaily[day];
  }
  const newClicks = Math.max(0, clicks - removed);

  if (removed === 0) {
    return { slug, kind: "nothing", removed: 0, deletes: [], puts: [], before, intended: before };
  }
  if (newClicks === 0) {
    return {
      slug, kind: "zero", removed, puts: [], before,
      deletes: keysOf(slug).filter((k) => cur[k] != null),
      intended: { clicks: null, daily: null, first: null },
    };
  }
  let newFirst = before.first;
  const days = Object.keys(newDaily).sort();
  if (before.first && before.first >= WINDOW_START && !(before.first in newDaily) && days.length) {
    newFirst = days[0];
  }
  const puts = [
    { key: `daily:${slug}`, value: JSON.stringify(newDaily) },
    { key: `clicks:${slug}`, value: String(newClicks) },
  ];
  if (newFirst !== before.first) puts.push({ key: `first:${slug}`, value: newFirst });
  return {
    slug, kind: "keep", removed, deletes: [], puts, before,
    intended: { clicks: String(newClicks), daily: JSON.stringify(newDaily), first: newFirst },
  };
}

// Does what's in KV now match what we intended, allowing for real clicks
// added since? Window days must match exactly; any extra clicks must show up
// as extra daily counts on days after the window; first: may only be
// (re)stamped by a real click after the window.
function check(intended, now, slug) {
  const iD = parseDaily(intended.daily, slug), nD = parseDaily(now.daily, slug);
  const problems = [];
  for (const d of new Set([...Object.keys(iD), ...Object.keys(nD)])) {
    if (d <= WINDOW_END && num(iD[d]) !== num(nD[d])) problems.push(`daily ${d} is ${num(nD[d])}, intended ${num(iD[d])}`);
  }
  const extraClicks = num(now.clicks) - num(intended.clicks);
  const sum = (o) => Object.values(o).reduce((a, b) => a + num(b), 0);
  const extraDaily = sum(nD) - sum(iD);
  if (extraClicks < 0) problems.push(`clicks ${now.clicks}, intended ${intended.clicks}`);
  else if (extraClicks !== extraDaily) problems.push(`clicks up ${extraClicks} but daily up ${extraDaily}`);
  if (now.first !== intended.first && !(intended.first == null && now.first > WINDOW_END)) {
    problems.push(`first ${now.first}, intended ${intended.first}`);
  }
  const exact = now.clicks === intended.clicks && now.first === intended.first &&
    JSON.stringify(Object.entries(iD).sort()) === JSON.stringify(Object.entries(nD).sort());
  return { ok: problems.length === 0, exact, problems };
}

// ── verify ────────────────────────────────────────────────────────────
function verify(progress, slugs, backup, remove, runStart) {
  const changed = Object.keys(progress.done).filter((s) => progress.done[s].kind !== "nothing");
  const thisRun = runStart ? changed.filter((s) => progress.done[s].at >= runStart) : [];
  const pool = thisRun.length ? thisRun : changed;
  // 10 spread evenly over the pool (keep slugs come first, so both kinds show)
  const picked = verifyAll ? changed : pool.length <= 10 ? pool : Array.from({ length: 10 }, (_, i) => pool[Math.floor((i * pool.length) / 10)]);
  const special = slugs.filter((s) => s.split("~")[0] === SPECIAL);
  const all = [...new Set([...picked, ...special])];
  const cur = bulkGet(all.flatMap(keysOf));

  let bad = 0;
  if (verifyAll) console.log(`\nVerify all: ${picked.length} changed slugs`);
  else console.log(`\nVerify: ${picked.length} changed slugs${thisRun.length ? " from this run" : ""} + ${special.length} ${SPECIAL} links`);
  for (const s of all) {
    const now = valuesOf(s, cur);
    const shown = `clicks=${now.clicks} first=${now.first} daily=${now.daily}`;
    const d = progress.done[s];
    if (!d) { console.log(`  not done   ${s}  ${shown}`); continue; }
    const problems = [];
    // 1. KV now vs what the script intended
    const c = check(d.intended, now, s);
    problems.push(...c.problems);
    // 2. what the script intended vs backup minus the removal (window days)
    if (backup) {
      const b = parseDaily(backup.values[`daily:${s}`], s), iD = parseDaily(d.intended.daily, s);
      for (const [day, n] of Object.entries(remove[s])) {
        const want = Math.max(0, num(b[day]) - n);
        if (num(iD[day]) !== want) problems.push(`intended ${day}=${num(iD[day])} but backup minus removal is ${want}`);
      }
      const bClicks = num(backup.values[`clicks:${s}`]);
      const bRemovable = Object.entries(remove[s]).reduce((a, [day, n]) => a + Math.min(num(b[day]), n), 0);
      const want = Math.max(0, bClicks - bRemovable);
      // intended may be higher only by real clicks between backup and change
      if (num(d.intended.clicks) < want) problems.push(`intended clicks ${num(d.intended.clicks)} below backup minus removal ${want}`);
    }
    if (problems.length) bad++;
    const label = problems.length ? "MISMATCH " : c.exact ? "match    " : "new click";
    if (verifyAll && !problems.length && c.exact) continue; // only show the interesting ones
    console.log(`  ${label}  ${s} (${d.kind}, -${d.removed})  ${shown}`);
    for (const p of problems) console.log(`             ${p}`);
  }
  console.log(bad ? `Verify: ${bad} MISMATCH — look before running again` : "Verify: all as intended");
  return bad;
}

// ── main ──────────────────────────────────────────────────────────────
const corrections = JSON.parse(readFileSync(CORRECTIONS, "utf8"));
const remove = corrections.remove;
const slugs = Object.keys(remove);
const total = slugs.reduce((n, s) => n + Object.values(remove[s]).reduce((a, b) => a + b, 0), 0);
if (slugs.length !== corrections.expect.links || total !== corrections.expect.clicks) {
  die(`file has ${slugs.length} links / ${total} clicks, expect says ${corrections.expect.links} / ${corrections.expect.clicks}`);
}
for (const s of slugs) {
  for (const [d, n] of Object.entries(remove[s])) {
    if (!inWindow(d)) die(`${s} has a day outside 1-10 December: ${d}`);
    if (!Number.isInteger(n) || n <= 0) die(`${s} ${d} has a bad count: ${n}`);
  }
}
console.log(`Corrections: ${slugs.length} links, ${total} clicks (matches expect)`);

if (localDir) {
  console.log(`LOCAL test against ${resolve(localDir)}`);
} else {
  const who = wrangler(["whoami"]);
  if (!who.includes(ACCOUNT)) die(`npx wrangler whoami is not logged in to account ${ACCOUNT}; run npx wrangler login`);
  console.log(`wrangler logged in; account ${ACCOUNT} present`);
}

const progress = existsSync(PROGRESS)
  ? JSON.parse(readFileSync(PROGRESS, "utf8"))
  : { done: {}, pending: {}, runs: [] };
progress.pending ||= {};
const saveProgress = () => { if (!dryRun) writeFileSync(PROGRESS, JSON.stringify(progress, null, 1) + "\n"); };
const backupNow = existsSync(BACKUP) ? JSON.parse(readFileSync(BACKUP, "utf8")) : null;

if (verifyOnly) process.exit(verify(progress, slugs, backupNow, remove, null) ? 1 : 0);

// A batch recorded as pending was being applied when a run ended. Find out
// whether it landed before doing anything else.
const pendingSlugs = Object.keys(progress.pending);
if (pendingSlugs.length) {
  console.log(`Resolving ${pendingSlugs.length} pending slugs from an interrupted run`);
  const cur = bulkGet(pendingSlugs.flatMap(keysOf));
  for (const s of pendingSlugs) {
    const p = progress.pending[s], now = valuesOf(s, cur);
    if (check(p.intended, now, s).ok) progress.done[s] = p;
    else if (JSON.stringify(now) !== JSON.stringify(p.before)) {
      die(`pending slug ${s} is neither as before nor as intended; check it by hand (progress file, pending)`);
    }
    delete progress.pending[s]; // as before: planned again below
  }
  saveProgress();
}

// Backup, once. Never overwritten.
let backup = backupNow;
if (backup) {
  console.log(`Backup exists, left as is (taken ${backup.taken})`);
} else {
  const values = bulkGet(slugs.flatMap(keysOf));
  backup = { taken: new Date().toISOString(), namespace: NAMESPACE, values };
  if (!dryRun) writeFileSync(BACKUP, JSON.stringify(backup, null, 1) + "\n", { flag: "wx" });
  console.log(`Backup ${dryRun ? "read (dry run, not saved)" : "saved"}: ${Object.keys(values).length} keys`);
}

const run = {
  started: new Date().toISOString(), maxDeletes, maxWrites, dryRun,
  slugsDone: 0, clicksRemoved: 0, deletes: 0, writes: 0, stoppedBy: null,
};

// Order: keep first, then zero, then nothing-to-do. Classified on a fresh
// read; each batch is read again right before it is changed.
let todo = slugs.filter((s) => !progress.done[s]);
{
  const cur = bulkGet(todo.flatMap(keysOf));
  const rank = { keep: 0, zero: 1, nothing: 2 };
  const kind = Object.fromEntries(todo.map((s) => [s, plan(s, remove[s], cur).kind]));
  todo = todo.sort((a, b) => rank[kind[a]] - rank[kind[b]]); // stable: file order within a kind
  const n = (k) => todo.filter((s) => kind[s] === k).length;
  console.log(`To do: ${todo.length} slugs (${slugs.length - todo.length} already done): ${n("keep")} keep clicks, ${n("zero")} go to zero, ${n("nothing")} nothing left to remove`);
}

for (let i = 0; i < todo.length && !run.stoppedBy; i += BATCH) {
  const batch = todo.slice(i, i + BATCH);
  const cur = bulkGet(batch.flatMap(keysOf)); // re-read right before changing
  const go = [];
  const dels = [], puts = [];
  for (const slug of batch) {
    const p = plan(slug, remove[slug], cur);
    if (run.deletes + dels.length + p.deletes.length > maxDeletes) { run.stoppedBy = "deletes budget"; break; }
    if (run.writes + puts.length + p.puts.length > maxWrites) { run.stoppedBy = "writes budget"; break; }
    dels.push(...p.deletes);
    puts.push(...p.puts);
    go.push(p);
  }
  if (!go.length) break;
  const entry = (p) => ({ at: new Date().toISOString(), kind: p.kind, removed: p.removed, before: p.before, intended: p.intended });
  if (!dryRun) {
    for (const p of go) progress.pending[p.slug] = entry(p);
    saveProgress();
    bulkDelete(dels);
    bulkPut(puts);
    for (const p of go) {
      progress.done[p.slug] = progress.pending[p.slug];
      delete progress.pending[p.slug];
    }
    saveProgress();
  }
  run.deletes += dels.length;
  run.writes += puts.length;
  run.slugsDone += go.length;
  run.clicksRemoved += go.reduce((a, p) => a + p.removed, 0);
  const k = (kind) => go.filter((p) => p.kind === kind).length;
  console.log(`  batch ${i / BATCH + 1}: ${go.length} slugs (${k("keep")} keep, ${k("zero")} zero, ${k("nothing")} nothing), ${dels.length} deletes, ${puts.length} writes`);
}

run.finished = new Date().toISOString();
run.slugsLeft = slugs.filter((s) => !progress.done[s]).length;
if (!dryRun) { progress.runs.push(run); saveProgress(); }

const done = Object.values(progress.done);
const kinds = done.reduce((a, d) => ((a[d.kind] = (a[d.kind] || 0) + 1), a), {});
console.log(`
Summary${dryRun ? " (DRY RUN, nothing changed)" : ""}
  this run:  ${run.slugsDone} slugs done, ${run.clicksRemoved} clicks removed, ${run.deletes} deletes, ${run.writes} writes${run.stoppedBy ? `; stopped by ${run.stoppedBy}` : ""}
  all runs:  ${done.length} slugs done ${JSON.stringify(kinds)}, ${done.reduce((n, d) => n + d.removed, 0)} clicks removed
  slugs left: ${run.slugsLeft}`);

if (!dryRun && run.slugsDone) {
  const wait = KV_CACHE_MS - (Date.now() - Date.parse(run.finished));
  if (wait > 0) {
    console.log(`\nWaiting ${Math.ceil(wait / 1000)} s for KV's read cache before verifying`);
    await new Promise((r) => setTimeout(r, wait));
  }
}
if (!dryRun) process.exit(verify(progress, slugs, backup, remove, run.started) ? 1 : 0);
