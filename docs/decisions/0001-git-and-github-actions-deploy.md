# 0001 — Code in git, deployed by GitHub Actions

**Date:** 9 December 2026 · **Status:** accepted

## Context
Up to v27 each version was a file pasted into the Cloudflare dashboard. No history, no rollback beyond Cloudflare's deployment list, and the v24 docs had silently fallen three versions behind the live code.

## Options
1. Keep pasting into the dashboard.
2. Claude Code runs `wrangler deploy` from the Mac with a Cloudflare token in the shell.
3. Push to GitHub; a GitHub Action deploys.

## Decision
Option 3. Every deploy is a commit that can be reviewed and reverted; the Cloudflare token lives only in GitHub secrets, never on the Mac or in a chat. Development happens in Claude Code in the terminal, in `~/link-tracker`.

## Consequences
- Pushing to `main` is a production deploy. There is no staging environment yet (the product plan calls for one).
- The first commit (`6a65bc8`) is the live v27, unchanged, as the rollback point.
