# 0002 — Plain-text vars stay in the Cloudflare dashboard

**Date:** 9 December 2026 · **Status:** accepted

## Context
`wrangler deploy` replaces the Worker's plain-text vars with whatever `wrangler.toml` declares. One of them, `EXCLUDE_EMAILS`, holds email addresses that shouldn't be in git.

## Options
1. Declare all vars in `wrangler.toml`.
2. Declare the harmless ones in `wrangler.toml`, keep `EXCLUDE_EMAILS` elsewhere.
3. Declare none; `keep_vars = true` so deploys leave dashboard vars alone.

## Decision
Option 3. One place for all config, no emails in git, and the first deploy couldn't wipe anything. Confirmed: all vars and secrets survived run #1.

## Consequences
Config is not reproducible from the repo alone; `architecture.md` lists every var and secret by name. A new var must be added in the dashboard before the code that reads it is pushed. Revisit when a staging environment exists.
