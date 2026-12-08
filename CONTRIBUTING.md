# Contributing

## What never goes in this repository

Commits, code comments, issues, pull requests, CI logs and release notes must
not contain:

- Research, reviews or comparisons of other software, or notes on where an
  idea came from. Describe what the code does, not what inspired it.
- Personal data: names, email addresses, account ids, store logins, library
  contents, listening history, real media or screenshots of real libraries.
  Test fixtures use generated or public-domain data only.
- Details of anyone's local system: absolute paths, machine or user names,
  LAN addresses or ports. Config comes from environment variables; see
  `.env.example`.
- Secrets or security material: tokens, keys, credentials, device keys,
  signing certificates, or details of open vulnerabilities (report those
  through a private security advisory).

Keep that material in `.local/` (gitignored). Your own plugins go in
`plugins/` (gitignored).

## How it's enforced

- `.githooks/pre-commit` runs gitleaks (if installed) and
  `scripts/leak-scan.mjs` on staged changes; `.githooks/commit-msg` scans the
  commit message. `npm install` enables these hooks.
- The scanner also checks a private denylist of terms, read from
  `.local/denylist.txt` on your machine and from the `LEAK_DENYLIST` secret in
  CI. The list itself is never committed.
- CI runs the same scans on every push and pull request, and never prints what
  it matched.

## Branches

`main` is always releasable. Work happens on a branch with a draft pull
request; merges are squashed.
