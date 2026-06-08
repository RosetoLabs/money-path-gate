# Changelog

All notable changes to the shared money-path gate. Consumers pin an exact tag
(never `@main`); a bump is a deliberate, reviewed PR that the gate itself flags
as money-path.

## v1.2.0 — EDM-621 gate hardening

Closes the 4 bypasses the EDM-612 QA adversary found on the gate's first shadow run.

- **fix #1 (MED) — trailer bypass:** `dogfooded-by:` validated as a real git
  trailer (final trailer block) AND against the new `roster` input. Subject-line
  keyword and single-char junk values no longer read as reviewed. Logic lives in
  the tested classifier module (`parseDogfootedByTrailer`), surfaced to the audit
  YAML via `--trailer-reviewed`.
- **fix #2 (MED) — unanchored new-dir grep:** new-dir membership decided by the
  classifier's MONEYPATH-block parse (`isDirListedInMoneyBlock` / `--dir-listed`),
  not a raw `grep` over the whole CODEOWNERS file.
- **fix #3 (LOW) — rename miss:** new-dir audit uses `--diff-filter=ACR` (was `A`).
- **fix #4 (LOW) — fork PR:** detect fork PRs (read-only token) and emit a
  token-free `::warning::` + job summary requiring manual money-path review;
  skip the doomed status/label/comment writes. Does NOT use `pull_request_target`.
- **New audit input:** `roster` (comma-separated; empty = presence-only).
- **Tests:** 12 → 27 (node:test), incl. both documented bypass cases.

## v1.1.0

- Parameterize `status_context` on the reusable check (parallel-run migration support).

## v1.0.0

- Initial extraction from dropp-backend: fail-closed classifier, reusable
  pre-merge check + post-merge audit, self-CI, `--field` mode (HIGH fail-open fix).
