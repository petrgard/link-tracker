# 0003 — One GitHub token on the Mac for all repos

**Date:** 9 December 2026 · **Status:** accepted

## Context
macOS Keychain stores one credential for `github.com`. A token scoped to another project caused a 403 on the first push here.

## Options
1. One fine-grained token covering every repo Claude Code works in.
2. `git config --global credential.useHttpPath true` and a token per repo.
3. SSH keys.

## Decision
Option 1. Simplest with a handful of personal repos. Needs Contents and Workflows read/write.

## Consequences
Every new repo must be added to the token, or pushes fail with 403. When the token expires: regenerate, erase from Keychain, push once.
