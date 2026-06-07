# money-path-gate

Dropp's shared money-path PR gate (EDM-612). One source of truth for the classifier + the pre-merge check and post-merge audit, consumed by every Dropp repo via reusable GitHub workflows. **Agents prepare; humans merge. Money-path always gets a human (G2).**

> **Detection / deterrence, NOT prevention.** On the free GitHub plan there's no branch protection, so the gate posts a visible signal + audit trail — it cannot block the merge button. A bypass is never silent (post-merge auditor). Real prevention needs GitHub Team.

## What's here

- `scripts/money-path-classifier.mjs` — fail-closed classifier. Reads the **consumer's** `.github/CODEOWNERS` `MONEYPATH-START/END` block as the money-path glob list. `--field moneyPath` prints a bare `true`/`false` (no JSON-parse-of-stdout fail-open).
- `.github/workflows/money-path-check.yml` — reusable (`workflow_call`) pre-merge signal.
- `.github/workflows/money-path-audit.yml` — reusable post-merge backstop.
- `.github/workflows/self-ci.yml` — this repo tests itself (12 node:test cases) before any release tag.

## How a consumer repo adopts it

1. **Keep your own `.github/CODEOWNERS`** with a `MONEYPATH-START/END` block listing *your* repo's money surfaces. The glob list is per-repo (each repo's money paths differ); the classifier is shared.

2. **Add two thin caller workflows**, pinned to an exact SHA or immutable tag (NOT `@main` / a moving major — a shared mistake must never silently change every gate; pin bumps are deliberate, reviewed PRs, and the gate flags them as money-path).

`.github/workflows/money-path-check.yml`:
```yaml
name: Money-path check
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
jobs:
  gate:
    uses: RosetoLabs/money-path-gate/.github/workflows/money-path-check.yml@<PINNED_SHA>
    with:
      gate_ref: <PINNED_SHA>   # same SHA — the workflow checks out the classifier at this ref
    permissions:
      contents: read
      pull-requests: write
      statuses: write
```

`.github/workflows/money-path-audit.yml`:
```yaml
name: Money-path audit
on:
  push:
    branches: [main]
jobs:
  audit:
    uses: RosetoLabs/money-path-gate/.github/workflows/money-path-audit.yml@<PINNED_SHA>
    with:
      gate_ref: <PINNED_SHA>
      new_dir_globs: '^routes/[^/]+/'   # backend; frontend uses '^src/(_redux|pages|components)/[^/]+/'
    secrets:
      slack_webhook: ${{ secrets.SLACK_MONEYPATH_AUDIT_WEBHOOK_URL }}
    permissions:
      contents: read
      issues: write
```

3. **Migrate safely (never a dark-gate window):** add the caller workflow *alongside* the existing inline gate, verify on a test money-path PR that it fires the same signal, THEN remove the inline workflow. One repo verified before the next.

## Reviewing the human signal

When a PR is flagged: dogfood it, then add `dogfooded-by: <name>` to the merge commit so the post-merge auditor records the review.

## Releasing a change (the N-repo-fix-once payoff)

1. Land the change here; `self-ci` must be green.
2. Cut an immutable tag (e.g. `v1.1.0`) / note the SHA.
3. Bump each consumer's pinned `@<sha>` in a PR — which the gate flags as money-path, so each bump is itself dogfooded. Deliberate, blast-radius-contained.
