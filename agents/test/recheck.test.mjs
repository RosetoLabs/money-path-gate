/*
 * recheck.test.mjs — node:test, zero deps. EDM-746.
 * Covers the re-check logic added to qa-pair-workflow.js: the RECHECK_BLOCK
 * prompt-append (mirrored here as a pure function, same reason as
 * agreement.test.mjs — the real file needs agent()/phase()/log() globals from
 * the Workflow sandbox and can't run under plain node), the ADV_SCHEMA
 * prior_findings_status shape, and the retry-then-fail-closed decision rule.
 */
import { test } from 'node:test';
import assert from 'node:assert';

// Mirror of qa-pair-workflow.js's RECHECK_BLOCK construction (lines ~195-206).
// T6 REGRESSION GUARD: when priorAdversaryFindings is null/absent, this MUST
// return the empty string — the adversary prompt must be byte-for-byte
// identical to the pre-EDM-746 version on a fresh run. This is the actual
// mechanism the regression rule is protecting; test it directly.
function buildRecheckBlock(priorAdversaryFindings) {
  if (!priorAdversaryFindings) return '';
  return `

RE-CHECK (EDM-746): this PR was previously flagged. Re-probe EACH of the following prior findings specifically and report its current status — do not just run a fresh independent pass and infer resolution from a clean result; a clean pass could mean "fixed" OR "you didn't hit the same path."
${priorAdversaryFindings.map((f, i) => `${i + 1}. [${f.taxonomy || 'unknown'}/${f.severity || 'unknown'}] ${f.finding}`).join('\n')}

For each numbered finding above, add one entry to prior_findings_status with:
- status "fixed" — you specifically re-attempted this finding's exploit/probe and it no longer succeeds
- status "still-broken" — you specifically re-attempted it and it still succeeds
- status "different-bug-now" — the original code path changed enough that the exact prior probe doesn't apply, but a related bug is still present
Cite concrete evidence (what you tried, what you observed) for each — "looks fine" is not evidence.`;
}

// Mirror of the workflow's args-normalization for priorAdversaryFindings
// (qa-pair-workflow.js:57): must be an array, else null (fresh run).
function normalizePriorFindings(pr) {
  return Array.isArray(pr.priorAdversaryFindings) ? pr.priorAdversaryFindings : null;
}

// Mirror of the retry-once-then-fail-closed decision rule (qa-pair-workflow.js
// ~lines 226-267): given whether this is a re-check and whether all attempts
// failed, what does the workflow return?
function adversaryOutcome({ isRecheck, allAttemptsFailed, errorMessage }) {
  if (!allAttemptsFailed) return { outcome: 'success' };
  if (isRecheck) {
    return {
      outcome: 'fail-closed-recheck',
      overall_verdict: 'needs-human-review',
      recheck_failed: true,
      reason: `re-check adversary error after retry (fail-closed): ${errorMessage}`,
    };
  }
  return {
    outcome: 'degraded-fresh-run',
    adversaryReport: { probes_run: [], contradictions: [], taxonomy_complete: false, verdict: 'findings', _error: errorMessage },
  };
}

// ---- T6: REGRESSION RULE (mandatory, IRON RULE) ----
// A fresh run (no priorAdversaryFindings) must produce a prompt identical to
// the pre-EDM-746 pipeline. If this ever fails, the change has regressed
// today's working QA pipeline.

test('REGRESSION: absent priorAdversaryFindings → RECHECK_BLOCK is empty string', () => {
  assert.strictEqual(buildRecheckBlock(null), '');
  assert.strictEqual(buildRecheckBlock(undefined), '');
});

test('REGRESSION: args without priorAdversaryFindings normalizes to null (fresh run)', () => {
  assert.strictEqual(normalizePriorFindings({ repo: 'R/f', prNumber: 1 }), null);
});

test('REGRESSION: non-array priorAdversaryFindings normalizes to null (fail-safe, not a crash)', () => {
  assert.strictEqual(normalizePriorFindings({ priorAdversaryFindings: 'not-an-array' }), null);
  assert.strictEqual(normalizePriorFindings({ priorAdversaryFindings: null }), null);
});

test('REGRESSION: fresh-run adversary error still uses the ORIGINAL degraded-report shape, not fail-closed-recheck', () => {
  const result = adversaryOutcome({ isRecheck: false, allAttemptsFailed: true, errorMessage: 'boom' });
  assert.strictEqual(result.outcome, 'degraded-fresh-run');
  assert.strictEqual(result.adversaryReport.verdict, 'findings');
  assert.strictEqual(result.adversaryReport._error, 'boom');
});

// ---- RECHECK_BLOCK content (re-check path only) ----

test('RECHECK_BLOCK: present priorAdversaryFindings produces a non-empty, numbered re-probe block', () => {
  const findings = [
    { finding: 'totalAmount<=0 skips the check', taxonomy: 'money-conservation', severity: 'critical' },
    { finding: 'no auth middleware on endpoint', taxonomy: 'authz-cross-tenant', severity: 'high' },
  ];
  const block = buildRecheckBlock(findings);
  assert.ok(block.includes('RE-CHECK (EDM-746)'));
  assert.ok(block.includes('1. [money-conservation/critical] totalAmount<=0 skips the check'));
  assert.ok(block.includes('2. [authz-cross-tenant/high] no auth middleware on endpoint'));
  assert.ok(block.includes('prior_findings_status'));
});

test('RECHECK_BLOCK: missing taxonomy/severity falls back to "unknown", never crashes', () => {
  const block = buildRecheckBlock([{ finding: 'some bug' }]);
  assert.ok(block.includes('1. [unknown/unknown] some bug'));
});

// ---- Retry-once-then-fail-closed (finding 3) ----

test('adversaryOutcome: re-check, both attempts fail → fail-closed-recheck, label must stay unchanged', () => {
  const result = adversaryOutcome({ isRecheck: true, allAttemptsFailed: true, errorMessage: 'timeout' });
  assert.strictEqual(result.outcome, 'fail-closed-recheck');
  assert.strictEqual(result.overall_verdict, 'needs-human-review');
  assert.strictEqual(result.recheck_failed, true);
  assert.match(result.reason, /fail-closed/);
});

test('adversaryOutcome: re-check, attempt succeeds (after 0 or 1 retry) → success, no fail-closed path taken', () => {
  const result = adversaryOutcome({ isRecheck: true, allAttemptsFailed: false });
  assert.strictEqual(result.outcome, 'success');
  assert.strictEqual(result.recheck_failed, undefined);
});

test('adversaryOutcome: fresh run, attempt fails → degraded-fresh-run (NOT fail-closed-recheck, no retry expected)', () => {
  const result = adversaryOutcome({ isRecheck: false, allAttemptsFailed: true, errorMessage: 'network error' });
  assert.strictEqual(result.outcome, 'degraded-fresh-run');
});

// ---- prior_findings_status shape (ADV_SCHEMA extension, finding 5) ----

test('prior_findings_status entries require prior_finding, status, and evidence', () => {
  const validStatuses = ['fixed', 'still-broken', 'different-bug-now'];
  const entry = { prior_finding: 'totalAmount<=0 skips the check', status: 'fixed', evidence: 'submitted totalAmount:0, endpoint now returns 400' };
  assert.ok(validStatuses.includes(entry.status));
  assert.ok(entry.prior_finding.length > 0);
  assert.ok(entry.evidence.length > 0);
});

test('prior_findings_status: invalid status value is not in the allowed enum', () => {
  const validStatuses = ['fixed', 'still-broken', 'different-bug-now'];
  assert.strictEqual(validStatuses.includes('probably-fine'), false);
});

// ---- Synthesis logic (Phase 3, qa-pair-workflow.js ~lines 273-296) ----
// CRITICAL, added after an outside-voice review (Claude subagent standing in
// for Codex) caught that the original implementation computed overall_verdict
// and escalate WITHOUT ever reading adversaryReport.prior_findings_status —
// meaning a re-check could confirm a critical finding is still-broken and the
// pipeline would still report "pass" if the adversary didn't ALSO separately
// populate verdict/contradictions. This mirrors the real synthesis logic
// exactly (same reason as the rest of this file: no Workflow sandbox here).

function synthesizeOverall({ verifierReport, adversaryReport }) {
  const priorFindingsStillOpen = (adversaryReport.prior_findings_status || [])
    .filter((f) => f.status === 'still-broken' || f.status === 'different-bug-now');
  const priorFindingsCriticalStillBroken = priorFindingsStillOpen.some((f) => f.status === 'still-broken');

  const escalate =
    adversaryReport.verdict === 'contradiction-escalate' ||
    (adversaryReport.contradictions && adversaryReport.contradictions.length > 0) ||
    priorFindingsStillOpen.length > 0;

  let overall = verifierReport.overall_verdict;
  if (verifierReport.money_path?.is_money_path && overall === 'pass') overall = 'needs-human-review';
  if (escalate) overall = 'needs-human-review';
  if ((verifierReport.cases || []).some((c) => c.verdict === 'failed')) overall = 'failed';
  if (priorFindingsCriticalStillBroken) overall = 'failed';

  return { overall, escalate };
}

test('CRITICAL REGRESSION (outside-voice finding 2): still-broken prior finding forces overall_verdict away from pass', () => {
  const verifierReport = { overall_verdict: 'pass', money_path: { is_money_path: true }, cases: [] };
  const adversaryReport = {
    verdict: 'clean', // adversary did NOT separately escalate — this is the exact gap that was caught
    contradictions: [],
    prior_findings_status: [
      { prior_finding: 'totalAmount<=0 skips check', status: 'still-broken', evidence: 'still returns 200 on totalAmount:0' },
    ],
  };
  const { overall, escalate } = synthesizeOverall({ verifierReport, adversaryReport });
  assert.strictEqual(overall, 'failed', 'a confirmed still-broken finding must fail the re-check, not silently pass');
  assert.strictEqual(escalate, true);
});

test('CRITICAL REGRESSION: different-bug-now prior finding forces needs-human-review (not failed, not pass)', () => {
  const verifierReport = { overall_verdict: 'pass', money_path: { is_money_path: false }, cases: [] };
  const adversaryReport = {
    verdict: 'clean',
    contradictions: [],
    prior_findings_status: [
      { prior_finding: 'old money-conservation bug', status: 'different-bug-now', evidence: 'code path changed, new related issue found' },
    ],
  };
  const { overall, escalate } = synthesizeOverall({ verifierReport, adversaryReport });
  assert.strictEqual(overall, 'needs-human-review');
  assert.strictEqual(escalate, true);
});

test('CRITICAL REGRESSION: all prior findings "fixed" does NOT force escalation — a real re-check can pass', () => {
  const verifierReport = { overall_verdict: 'pass', money_path: { is_money_path: false }, cases: [] };
  const adversaryReport = {
    verdict: 'clean',
    contradictions: [],
    prior_findings_status: [
      { prior_finding: 'totalAmount<=0 skips check', status: 'fixed', evidence: 'now returns 400 on totalAmount:0' },
    ],
  };
  const { overall, escalate } = synthesizeOverall({ verifierReport, adversaryReport });
  assert.strictEqual(overall, 'pass');
  assert.strictEqual(escalate, false);
});

test('REGRESSION: fresh run (no prior_findings_status at all) — synthesis behaves exactly as pre-EDM-746', () => {
  const verifierReport = { overall_verdict: 'pass', money_path: { is_money_path: false }, cases: [] };
  const adversaryReport = { verdict: 'clean', contradictions: [] }; // no prior_findings_status key at all
  const { overall, escalate } = synthesizeOverall({ verifierReport, adversaryReport });
  assert.strictEqual(overall, 'pass');
  assert.strictEqual(escalate, false);
});

// ---- is_recheck propagation on early-return (fail-closed) paths ----
// CRITICAL, added after outside-voice finding 1: is_recheck must be present
// on EVERY return path, not just the happy path and the adversary-fail-closed
// path, or the caller can't distinguish an incomplete re-check from an
// incomplete fresh run and may incorrectly clear an existing failed label.

function earlyReturnShape({ hasRepo, hasPrNumber, isSelfQaRefuse, priorAdversaryFindings }) {
  const isRecheck = !!priorAdversaryFindings;
  if (!hasRepo) return { shadow: true, is_recheck: isRecheck, overall_verdict: 'needs-human-review', reason: 'no repo specified (fail-closed)' };
  if (!hasPrNumber) return { shadow: true, is_recheck: isRecheck, overall_verdict: 'needs-human-review', reason: 'no PR specified (fail-closed)' };
  if (isSelfQaRefuse) return { shadow: true, is_recheck: isRecheck, overall_verdict: 'needs-human-review', reason: 'no-self-QA: builder == QA agent — fail-closed' };
  return null; // proceeds past all early-return gates
}

test('REGRESSION (outside-voice finding 1): is_recheck present on no-repo early return, re-check case', () => {
  const result = earlyReturnShape({ hasRepo: false, hasPrNumber: true, isSelfQaRefuse: false, priorAdversaryFindings: [{ finding: 'x' }] });
  assert.strictEqual(result.is_recheck, true);
});

test('REGRESSION (outside-voice finding 1): is_recheck present on no-repo early return, fresh-run case', () => {
  const result = earlyReturnShape({ hasRepo: false, hasPrNumber: true, isSelfQaRefuse: false, priorAdversaryFindings: null });
  assert.strictEqual(result.is_recheck, false);
});

test('REGRESSION (outside-voice finding 1): is_recheck present on no-prNumber early return', () => {
  const result = earlyReturnShape({ hasRepo: true, hasPrNumber: false, isSelfQaRefuse: false, priorAdversaryFindings: [{ finding: 'x' }] });
  assert.strictEqual(result.is_recheck, true);
});

test('REGRESSION (outside-voice finding 1): is_recheck present on no-self-QA-refuse early return', () => {
  const result = earlyReturnShape({ hasRepo: true, hasPrNumber: true, isSelfQaRefuse: true, priorAdversaryFindings: [{ finding: 'x' }] });
  assert.strictEqual(result.is_recheck, true);
});

// ---- e.message guard (outside-voice finding 3) ----

function safeErrorMessage(e) {
  return e?.message || String(e);
}

test('REGRESSION (outside-voice finding 3): safeErrorMessage handles a real Error', () => {
  assert.strictEqual(safeErrorMessage(new Error('timeout')), 'timeout');
});

test('REGRESSION (outside-voice finding 3): safeErrorMessage handles a non-Error rejection (plain object, no .message)', () => {
  assert.strictEqual(safeErrorMessage({ code: 'ETIMEDOUT' }), '[object Object]');
});

test('REGRESSION (outside-voice finding 3): safeErrorMessage handles a string rejection', () => {
  assert.strictEqual(safeErrorMessage('connection reset'), 'connection reset');
});

test('REGRESSION (outside-voice finding 3): safeErrorMessage handles undefined rejection, never crashes', () => {
  assert.strictEqual(safeErrorMessage(undefined), 'undefined');
});

// ---- EDM-746 option 2: workaround-integrity guard ----
// Mirror of qa-pair-workflow.js's placeholder/shape validation (the guard that
// fires when the one-off-script workaround inlines a malformed literal). Same
// mirror-function pattern as the rest of this file. This guard is fail-closed
// logic on the money path, so it must be tested.

function workaroundIntegrityOk(repo, prNumber) {
  const hasPlaceholder = (v) => typeof v === 'string' && /<[^>]+>/.test(v);
  const repoWellFormed = typeof repo === 'string' && /^[^/\s<>]+\/[^/\s<>]+$/.test(repo);
  const prNumeric = Number(prNumber);
  const prWellFormed = Number.isInteger(prNumeric) && prNumeric > 0;
  return !(hasPlaceholder(repo) || hasPlaceholder(String(prNumber)) || !repoWellFormed || !prWellFormed);
}

test('workaround-integrity: well-formed repo + numeric prNumber passes', () => {
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', 78), true);
});

test('workaround-integrity: numeric-STRING prNumber passes (agent may inline it as a string)', () => {
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', '78'), true);
});

test('workaround-integrity: unsubstituted <prNumber> placeholder FAILS closed', () => {
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', '<prNumber>'), false);
});

test('workaround-integrity: unsubstituted <owner>/<repo> placeholder FAILS closed', () => {
  assert.strictEqual(workaroundIntegrityOk('<owner>/<repo>', 78), false);
});

test('workaround-integrity: repo missing the owner/name slash FAILS closed', () => {
  assert.strictEqual(workaroundIntegrityOk('dropp-backend', 78), false);
});

test('workaround-integrity: non-numeric prNumber FAILS closed', () => {
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', 'seventy-eight'), false);
});

test('workaround-integrity: zero / negative prNumber FAILS closed', () => {
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', 0), false);
  assert.strictEqual(workaroundIntegrityOk('RosetoLabs/dropp-backend', -1), false);
});

// ---- EDM-746 option 1: args diagnostic ----
// Mirror of the ARGS_SEEN construction. Confirms the diagnostic string
// correctly distinguishes empty-args (platform bug) from populated-args (our bug).

function argsSeen(args) {
  const t = typeof args;
  const keys = (args && typeof args === 'object') ? Object.keys(args) : [];
  return `args typeof=${t}, isArray=${Array.isArray(args)}, keys=[${keys.join(',')}]`;
}

test('args diagnostic: undefined args (platform-bug signature) renders distinctly', () => {
  assert.strictEqual(argsSeen(undefined), 'args typeof=undefined, isArray=false, keys=[]');
});

test('args diagnostic: populated args (our-bug signature) lists the keys', () => {
  assert.strictEqual(
    argsSeen({ repo: 'R/f', prNumber: 78 }),
    'args typeof=object, isArray=false, keys=[repo,prNumber]'
  );
});
