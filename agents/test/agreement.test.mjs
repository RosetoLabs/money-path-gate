/*
 * agreement.test.mjs — node:test, zero deps. EDM-626 2b.
 * Covers the pure agreement-log logic (backfill + summary) and the no-self-QA
 * decision rule. The full qa-pair-workflow.js can't run outside the Workflow
 * sandbox (no agent()/phase() globals), so its CRITICAL no-self-QA gate is
 * verified here as an extracted pure predicate that mirrors the workflow's check.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { backfill, agreementSummary } from '../record-human-verdict.mjs';

// Mirror of the workflow's no-self-QA gate (qa-pair-workflow.js): refuse if
// builder == QA agent, OR (fail-closed) if an agent-authored PR has no builder_id.
function noSelfQaVerdict({ builderId, qaAgentId, prClaimsAgentAuthor }) {
  if (builderId && builderId === qaAgentId) return 'refuse';
  if (prClaimsAgentAuthor && !builderId) return 'refuse'; // can't prove independence
  return 'proceed';
}

// ---- No-self-QA invariant (CRITICAL) ----

test('no-self-QA: builder == QA agent → refuse', () => {
  assert.strictEqual(noSelfQaVerdict({ builderId: 'dropp-qa-pair', qaAgentId: 'dropp-qa-pair' }), 'refuse');
});

test('no-self-QA: different builder → proceed', () => {
  assert.strictEqual(noSelfQaVerdict({ builderId: 'claude-builder-x', qaAgentId: 'dropp-qa-pair' }), 'proceed');
});

test('no-self-QA: agent-authored PR with NO builder_id → refuse (fail-closed)', () => {
  assert.strictEqual(noSelfQaVerdict({ builderId: '', qaAgentId: 'dropp-qa-pair', prClaimsAgentAuthor: true }), 'refuse');
});

test('no-self-QA: human-authored PR with no builder_id → proceed', () => {
  assert.strictEqual(noSelfQaVerdict({ builderId: '', qaAgentId: 'dropp-qa-pair', prClaimsAgentAuthor: false }), 'proceed');
});

// ---- Backfill ----

const seed = () => ([
  { repo: 'R/f', pr_number: 36, agent_verdict: 'needs-human-review', human_verdict: null, agree: null, money_path: true },
  { repo: 'R/f', pr_number: 40, agent_verdict: 'pass', human_verdict: null, agree: null, money_path: false },
]);

test('backfill: agree=true when verdicts match', () => {
  const { records, updatedIndex } = backfill(seed(), { repo: 'R/f', prNumber: 40, humanVerdict: 'pass', at: 'T' });
  assert.strictEqual(records[updatedIndex].agree, true);
  assert.strictEqual(records[updatedIndex].human_verdict, 'pass');
  assert.strictEqual(records[updatedIndex].human_verdict_at, 'T');
});

test('backfill: agree=false when verdicts differ', () => {
  const { records } = backfill(seed(), { repo: 'R/f', prNumber: 36, humanVerdict: 'failed', at: 'T' });
  const r = records.find((x) => x.pr_number === 36);
  assert.strictEqual(r.agree, false);
});

test('backfill: invalid human verdict throws', () => {
  assert.throws(() => backfill(seed(), { repo: 'R/f', prNumber: 36, humanVerdict: 'maybe', at: 'T' }), /invalid human_verdict/);
});

test('backfill: no open record throws', () => {
  assert.throws(() => backfill(seed(), { repo: 'R/f', prNumber: 999, humanVerdict: 'pass', at: 'T' }), /no open agent record/);
});

test('backfill: matches NEWEST open record for same PR', () => {
  const recs = [
    { repo: 'R/f', pr_number: 36, agent_verdict: 'pass', human_verdict: 'pass', agree: true, money_path: true }, // already backfilled
    { repo: 'R/f', pr_number: 36, agent_verdict: 'needs-human-review', human_verdict: null, agree: null, money_path: true }, // open
  ];
  const { updatedIndex } = backfill(recs, { repo: 'R/f', prNumber: 36, humanVerdict: 'needs-human-review', at: 'T' });
  assert.strictEqual(updatedIndex, 1); // the open one, not the closed one
});

// ---- Agreement summary (the shadow-exit signal) ----

test('summary: agreement rate + money-path false-pass count', () => {
  const recs = [
    { agent_verdict: 'pass', human_verdict: 'pass', agree: true, money_path: false },
    { agent_verdict: 'pass', human_verdict: 'failed', agree: false, money_path: true }, // money false-pass!
    { agent_verdict: 'needs-human-review', human_verdict: 'needs-human-review', agree: true, money_path: true },
    { agent_verdict: 'failed', human_verdict: null, agree: null, money_path: false }, // not scored yet
  ];
  const s = agreementSummary(recs);
  assert.strictEqual(s.n, 3); // only scored (agree true/false)
  assert.strictEqual(s.agreement_rate, 2 / 3);
  assert.strictEqual(s.money_path_n, 2);
  assert.strictEqual(s.money_path_false_pass, 1); // agent said pass, human disagreed, on a money PR
});

test('summary: empty log → null rate, no crash', () => {
  const s = agreementSummary([]);
  assert.strictEqual(s.n, 0);
  assert.strictEqual(s.agreement_rate, null);
});
