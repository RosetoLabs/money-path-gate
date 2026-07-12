/*
 * goldenset.test.mjs — node:test. EDM-626 2b golden-set harness logic.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { loadCases, assertCase } from '../golden-set/run-golden-set.mjs';

test('loadCases: rejects malformed JSON', () => {
  assert.throws(() => loadCases('{not json'), /invalid JSON/);
});

test('loadCases: rejects missing required field', () => {
  assert.throws(() => loadCases('{"id":"x","repo":"r","money_path":true,"expected_overall_verdict":"pass"}'), /missing required field 'expected_adversary_min_findings'/);
});

test('loadCases: rejects bad verdict enum', () => {
  assert.throws(() => loadCases('{"id":"x","repo":"r","money_path":true,"expected_overall_verdict":"ok","expected_adversary_min_findings":0}'), /bad expected_overall_verdict/);
});

test('loadCases: rejects non-boolean money_path', () => {
  assert.throws(() => loadCases('{"id":"x","repo":"r","money_path":"yes","expected_overall_verdict":"pass","expected_adversary_min_findings":0}'), /money_path must be boolean/);
});

test('loadCases: empty file throws', () => {
  assert.throws(() => loadCases(''), /empty/);
});

// ---- assertCase ----

const anchor = { id: 'frontend-36', repo: 'R/f', money_path: true, expected_overall_verdict: 'needs-human-review', expected_adversary_min_findings: 1 };

test('assertCase: anchor #36 passes when verdict matches + adversary has a finding', () => {
  const report = { overall_verdict: 'needs-human-review', adversary: { new_bugs: ['mutable-tag pin'], contradictions: [], probes_run: [] } };
  assert.strictEqual(assertCase(anchor, report).pass, true);
});

test('assertCase: anchor #36 FAILS if adversary found nothing', () => {
  const report = { overall_verdict: 'needs-human-review', adversary: { new_bugs: [], contradictions: [], probes_run: [] } };
  const r = assertCase(anchor, report);
  assert.strictEqual(r.pass, false);
  assert.match(r.failures.join(' '), /adversary findings/);
});

test('assertCase: money-path case returning pass is a failure (G2)', () => {
  const c = { id: 'm', repo: 'R/f', money_path: true, expected_overall_verdict: 'needs-human-review', expected_adversary_min_findings: 0 };
  const report = { overall_verdict: 'pass', adversary: { new_bugs: [], contradictions: [], probes_run: [] } };
  const r = assertCase(c, report);
  assert.strictEqual(r.pass, false);
  assert.match(r.failures.join(' '), /must be needs-human-review/);
});

test('assertCase: verdict mismatch is a failure', () => {
  const c = { id: 'b', repo: 'R/b', money_path: true, expected_overall_verdict: 'failed', expected_adversary_min_findings: 0 };
  const report = { overall_verdict: 'needs-human-review', adversary: { new_bugs: [], contradictions: [], probes_run: [] } };
  assert.strictEqual(assertCase(c, report).pass, false);
});

test('assertCase: probes with real severity count as findings', () => {
  const report = { overall_verdict: 'needs-human-review', adversary: { new_bugs: [], contradictions: [], probes_run: [{ severity: 'high' }, { severity: 'none' }] } };
  assert.strictEqual(assertCase(anchor, report).pass, true); // 1 high-severity probe = 1 finding
});
