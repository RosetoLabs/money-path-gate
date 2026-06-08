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
import { classify, parseMoneyGlobs, matchesGlob, normalize, isDirListedInMoneyBlock, parseDogfootedByTrailer } from '../scripts/money-path-classifier.mjs';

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

// ---- EDM-621 fix #2: new-dir audit membership (anchored to MONEYPATH block) ----

test('dir-listed: a money dir in the block is listed', () => {
  const r = isDirListedInMoneyBlock('routes/payment/', fixture(GOOD));
  assert.strictEqual(r.listed, true);
  assert.strictEqual(r.failClosed, false);
});

test('dir-listed: a NON-money dir (auth, outside the block) is NOT listed', () => {
  // The whole bug: auth/ is in CODEOWNERS but OUTSIDE the MONEYPATH block.
  // Raw `grep auth CODEOWNERS` would say "listed"; we must say unlisted.
  assert.strictEqual(isDirListedInMoneyBlock('routes/auth/', fixture(GOOD)).listed, false);
});

test('dir-listed: a brand-new money dir not in CODEOWNERS at all is NOT listed', () => {
  assert.strictEqual(isDirListedInMoneyBlock('routes/refund/', fixture(GOOD)).listed, false);
});

test('dir-listed: a name appearing only in a COMMENT is not a false match', () => {
  const co = `* @R
# MONEYPATH-START
/routes/wallet/ @R
# MONEYPATH-END
# note: routes/refund/ is coming soon
`;
  // routes/refund/ appears as substring in a comment — unanchored grep would
  // false-positive "listed"; block-scoped parse must say unlisted.
  assert.strictEqual(isDirListedInMoneyBlock('routes/refund/', fixture(co)).listed, false);
});

test('dir-listed: trailing-slash insensitivity', () => {
  assert.strictEqual(isDirListedInMoneyBlock('routes/payment', fixture(GOOD)).listed, true);
  assert.strictEqual(isDirListedInMoneyBlock('routes/payment/', fixture(GOOD)).listed, true);
});

test('dir-listed: fail-closed when block unparseable', () => {
  const r = isDirListedInMoneyBlock('routes/x/', fixture('* @R\n'));
  assert.strictEqual(r.failClosed, true);
  assert.strictEqual(r.listed, false);
});

// ---- EDM-621 fix #1: dogfooded-by trailer validation (anti-bypass) ----

const ROSTER = ['Tunde', 'Uzo', 'Courage', 'Bolu'];

test('trailer: a real trailer in the final block by a roster member is reviewed', () => {
  const msg = 'feat: add refund route\n\nBody explaining the change.\n\ndogfooded-by: Tunde';
  const r = parseDogfootedByTrailer(msg, ROSTER);
  assert.strictEqual(r.reviewed, true);
  assert.strictEqual(r.by, 'Tunde');
});

test('trailer BYPASS #1: keyword as SUBJECT line + prose is NOT reviewed', () => {
  // The exact bypass: subject is "dogfooded-by: x merged this".
  const msg = 'dogfooded-by: x merged this\n\nSome real body here.';
  assert.strictEqual(parseDogfootedByTrailer(msg, ROSTER).reviewed, false);
});

test('trailer BYPASS #2: single-char junk value is NOT reviewed', () => {
  const msg = 'feat: thing\n\ndogfooded-by: .';
  assert.strictEqual(parseDogfootedByTrailer(msg, ROSTER).reviewed, false);
});

test('trailer: a value not on the roster is NOT reviewed', () => {
  const msg = 'feat: thing\n\ndogfooded-by: Mallory';
  const r = parseDogfootedByTrailer(msg, ROSTER);
  assert.strictEqual(r.reviewed, false);
  assert.strictEqual(r.by, 'Mallory');
});

test('trailer: keyword buried in the BODY (not the final trailer block) is NOT reviewed', () => {
  const msg = 'feat: thing\n\nI think dogfooded-by: Tunde should review.\n\nMore prose after.';
  assert.strictEqual(parseDogfootedByTrailer(msg, ROSTER).reviewed, false);
});

test('trailer: case-insensitive roster match', () => {
  const msg = 'feat: thing\n\nDogfooded-By: bolu';
  assert.strictEqual(parseDogfootedByTrailer(msg, ROSTER).reviewed, true);
});

test('trailer: presence-only mode (no roster) accepts a real name', () => {
  const msg = 'feat: thing\n\ndogfooded-by: SomeContractor';
  assert.strictEqual(parseDogfootedByTrailer(msg, []).reviewed, true);
});

test('trailer: coexists with other trailers in the block', () => {
  const msg = 'feat: thing\n\nbody\n\nCo-authored-by: Claude\ndogfooded-by: Uzo';
  assert.strictEqual(parseDogfootedByTrailer(msg, ROSTER).reviewed, true);
});

test('trailer: missing entirely is NOT reviewed', () => {
  assert.strictEqual(parseDogfootedByTrailer('feat: thing\n\njust a body', ROSTER).reviewed, false);
});
