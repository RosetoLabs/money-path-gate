# Dropp Agentic QA Pair (EDM-612 / EDM-626 2b)

> **Where this lives.** This `agents/` subdir is the **runtime mirror** — the files the claude.ai/code Routine clones at run time (the Routine sandbox has no access to a developer's `~/dex/`). The **canonical dev copy** lives at `~/dex/04-Projects/dropp-ai-strategy/agent-doctrine/agents/` (registry, agreement-log dev copy). Edits should land in `~/dex` first, then PR'd into this mirror. Keep these in sync. **Tests + golden-set now live in BOTH places** (EDM-746) — the mirror's copy is what CI (`.github/workflows/self-ci.yml`, `agents-test` job) actually runs on every push/PR, since `qa-pair-workflow.js` only ever executes from this repo, never from `~/dex`.

The QA verifier + adversary that prepares a PR's dogfood gate. **Agents prepare; humans merge. Money-path always gets a human (G2).** Runs **across all Dropp repos** (frontend/backend/terminals).

## Files

| File | What |
|---|---|
| `qa-pair-workflow.js` | The Workflow script: verify → adversary → synthesize, ONE Routine run. Shadow mode (returns a report; never posts to the PR). Has the no-self-QA gate + emits an agreement-log record. |
| `qa-verifier-prompt.md` | Canonical operating prompt for the verifier. The agent READS this at runtime (the workflow points at it). |
| `qa-adversary-prompt.md` | Canonical operating prompt for the adversary. Same. |
| `shadow-agreement-log.jsonl` | Append-only: one record per shadow run. `human_verdict`/`agree` backfilled. The agreement rate over this is the PRIMARY shadow-exit signal. |
| `record-human-verdict.mjs` | Backfill a roster human's own dogfood verdict + compute agreement. `node record-human-verdict.mjs <repo> <pr> <pass\|needs-human-review\|failed>` |
| `golden-set/cases.jsonl` | Known-verdict PRs (anchor: dropp-frontend #36). |
| `golden-set/run-golden-set.mjs` | Assertion harness. `--validate` (plain node) checks cases; full run executes in the nightly Routine. |
| `test/*.test.mjs` | node:test. 44 cases: no-self-QA gate, backfill, agreement summary, golden-set logic, EDM-746 re-check synthesis + is_recheck propagation + error-message guards. Runs in CI on every push/PR (`self-ci.yml` → `agents-test` job). |
| `REGISTRY.md` | Agent registry + graduation gate. |

## How it runs (2b shadow)

```
PR opened ──► claude.ai/code Routine (Bolu-wired, EXTERNAL) ──► Workflow(qa-pair-workflow.js)
   args = { repo, prNumber, previewUrl?, changedFiles?, builder_id, head_sha, priorReportsText? }
        │
        ├─ no-self-QA gate: builder_id == qa_agent_id? → refuse (needs-human-review)
        ├─ verify (reads qa-verifier-prompt.md via its own Read tool)
        ├─ adversary (separate context, reads qa-adversary-prompt.md)
        └─ synthesize → returns report incl. report.agreement_log_record
        │
   Routine appends report.agreement_log_record to shadow-agreement-log.jsonl
     (stamps agent_run_at + head_sha from trigger context)
   Routine posts advisory PR label qa-verdict:pass|needs-review|failed (NOT a required check)
        │
   later: human dogfoods → `node record-human-verdict.mjs <repo> <pr> <verdict>` → agree computed
```

## Shadow-exit (when agent verdicts start counting toward graduation)

≥90% agreement over **N≥30** scored records, ≥2 weeks, **≥5 money-path PRs** in the sample, **ZERO money-path false-pass** (`agreementSummary()` reports all four). Even post-exit: **money-path PRs always keep a human** — the agent can graduate to replace-human only on NON-money PRs.

## Budget guard

verify+adversary = multiple agent runs/PR. On Claude Pro (~5 runs/day) size expected PRs/day before enabling the every-PR trigger. A rate-limited/skipped run MUST record `needs-human-review` (fail-closed) — never silent pass or an absent record.

## Not built here (out of 2b scope)

2a attribution/escape-rate · 2c browser-drive (blocked: EDM-595 + fixtures) · EDM-632 frontend tests (2a co-dep) · live cutover · full backfill automation. PR-label-writer + the Routine wiring are EXTERNAL (Bolu dashboard).

## Open: builder_id plumbing (O2)

The Routine must pass `builder_id` from the PR's author-agent tag. If PRs don't yet carry one, the no-self-QA gate degrades to: agent-authored PR + no builder_id → fail-closed needs-human-review. Confirm the PR-authoring convention at wiring time.
