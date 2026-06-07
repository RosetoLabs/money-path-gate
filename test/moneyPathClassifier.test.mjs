/*
 * moneyPathClassifier.test.js — node:test (zero deps; runs on any Node 18+).
 * Deliberately NOT mocha — the shared money-gate's own CI must be simple +
 * Node-version-robust (the consumer repos hit a yargs/ESM break on Node 22+;
 * node:test has no such fragility). Covers the full contract: happy path,
 * fail-closed, and the classify() boolean the --field CLI mode stringifies
 * (the fix for the QA-adversary HIGH fail-open).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, parseMoneyGlobs, matchesGlob, normalize } from '../scripts/money-path-classifier.mjs';

function fixture(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-'));
  const p = path.join(dir, 'CODEOWNERS');
  fs.writeFileSync(p, contents);
  return p;
}

const GOOD = `
* @RosetoLabs
# MONEYPATH-START
/routes/payment/        @RosetoLabs
/routes/wallet/         @RosetoLabs
/utils/slackNotify.js   @RosetoLabs
# MONEYPATH-END
/routes/auth/           @RosetoLabs
`;

test('happy: money dir flagged', () => {
  const r = classify(['routes/payment/x.js'], fixture(GOOD));
  assert.strictEqual(r.moneyPath, true);
  assert.strictEqual(r.failClosed, false);
});

test('happy: exact money file flagged', () => {
  assert.strictEqual(classify(['utils/slackNotify.js'], fixture(GOOD)).moneyPath, true);
});

test('happy: non-money NOT flagged', () => {
  const r = classify(['routes/auth/a.js', 'README.md'], fixture(GOOD));
  assert.strictEqual(r.moneyPath, false);
  assert.strictEqual(r.failClosed, false);
});

test('happy: mixed PR flagged if ANY money file', () => {
  assert.strictEqual(classify(['README.md', 'routes/wallet/w.js'], fixture(GOOD)).moneyPath, true);
});

test('happy: sibling dir not false-prefix matched', () => {
  assert.strictEqual(classify(['routes/payments/x.js'], fixture(GOOD)).moneyPath, false);
  assert.strictEqual(matchesGlob('routes/payment-history/x.js', 'routes/payment/'), false);
});

test('fail-closed: CODEOWNERS missing', () => {
  const r = classify(['README.md'], path.join(os.tmpdir(), 'nope-CODEOWNERS'));
  assert.strictEqual(r.moneyPath, true);
  assert.strictEqual(r.failClosed, true);
});

test('fail-closed: markers missing', () => {
  assert.strictEqual(classify(['README.md'], fixture('* @R\n')).failClosed, true);
});

test('fail-closed: block empty', () => {
  assert.strictEqual(classify(['README.md'], fixture('# MONEYPATH-START\n# MONEYPATH-END\n')).failClosed, true);
});

test('fail-closed: no changed files', () => {
  assert.strictEqual(classify([], fixture(GOOD)).failClosed, true);
});

test('parse: real block extracts globs', () => {
  const r = parseMoneyGlobs(fixture(GOOD));
  assert.strictEqual(r.ok, true);
  assert.ok(r.globs.length >= 3);
});

test('normalize strips leading ./ and /', () => {
  assert.strictEqual(normalize('/a/b'), 'a/b');
  assert.strictEqual(normalize('./a/b'), 'a/b');
});

test('field contract: classify returns clean boolean for the CLI --field to stringify', () => {
  assert.strictEqual(classify(['routes/payment/x.js'], fixture(GOOD)).moneyPath, true);
  assert.strictEqual(classify(['README.md'], fixture(GOOD)).moneyPath, false);
});
