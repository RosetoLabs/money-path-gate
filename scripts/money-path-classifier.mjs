#!/usr/bin/env node
/**
 * money-path-classifier.js  (ESM — repo is "type": "module")
 *
 * Decides whether a set of changed files touches Dropp's money path.
 * Single source of truth = the `money-path:begin/end` block in .github/CODEOWNERS
 * (DRY: no parallel glob list to drift). Money-path PRs require human review
 * (EDM-612 — clinical-grade rigour for payments, G2).
 *
 * FAIL-CLOSED CONTRACT (the whole point on a payments business):
 *   - CODEOWNERS missing / unreadable          -> money-path = TRUE  (require human)
 *   - MONEYPATH-START/END markers missing       -> money-path = TRUE
 *   - block present but empty                    -> money-path = TRUE
 *   - no changed files supplied                  -> money-path = TRUE
 *   These are "config-integrity" fail-closes: if the gate cannot trust its own
 *   rulebook, it requires a human.
 *
 *   SCOPE OF THE GUARANTEE (read this honestly — it is NOT per-unknown-path):
 *   A changed file is flagged money-path ONLY if it matches a known glob in the
 *   MONEYPATH block. A change in a path NOT listed (e.g. a brand-new
 *   `routes/refund/` nobody has added to CODEOWNERS yet) is classified
 *   NON-money. This is deliberate: true per-unknown-path fail-closed would flag
 *   every PR (every new file is "unknown") and the signal would become noise.
 *   The gap is covered by TWO compensating controls, not by this function:
 *     1. Self-governance — editing CODEOWNERS is itself money-path, so ADDING a
 *        money dir touches the rulebook and gets flagged.
 *     2. New-dir audit — the post-merge auditor (money-path-audit.yml) flags a
 *        new `routes/` subdir that landed without being added to CODEOWNERS.
 *   So a NEW money surface is caught when its CODEOWNERS entry is added (control 1)
 *   or, if someone skips that, at merge time (control 2) — not by this classifier.
 *
 *   Rationale: an under-flagged KNOWN money PR is an unreviewed payment change in
 *   prod. An over-flagged non-money PR costs one human glance. Bias to the cheap
 *   error WITHIN the known set; cover the unknown set with the audit, not noise.
 *
 * Matching model (deliberately simple + explicit, not full gitignore semantics):
 *   - entry ending in `/`  => directory prefix match
 *   - entry that is a file  => exact path match
 *   Leading `/` (repo-root anchor) is stripped for comparison.
 *
 * Usage:
 *   node money-path-classifier.js <file1> <file2> ...
 *   printf 'a.js\nb.js\n' | node money-path-classifier.js -
 *
 * Output (JSON on stdout):
 *   { "moneyPath": bool, "reason": str, "matched": [...], "failClosed": bool }
 * Exit code: 0 always (consumer reads moneyPath, not exit code).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CODEOWNERS_CANDIDATES = [
  path.join(__dirname, '..', 'CODEOWNERS'), // .github/CODEOWNERS (script lives in .github/scripts)
  path.join(process.cwd(), '.github', 'CODEOWNERS'),
  path.join(process.cwd(), 'CODEOWNERS'),
];

const BEGIN = 'MONEYPATH-START';
const END = 'MONEYPATH-END';

export function normalize(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '').trim();
}

/**
 * Parse the money-path globs out of CODEOWNERS.
 * @param {string} [overridePath] - explicit CODEOWNERS path (used by tests)
 * @returns {{ok:true, globs:string[], file:string} | {ok:false, reason:string}}
 */
export function parseMoneyGlobs(overridePath) {
  let file = null;
  const candidates = overridePath ? [overridePath] : CODEOWNERS_CANDIDATES;
  for (const c of candidates) {
    if (fs.existsSync(c)) { file = c; break; }
  }
  if (!file) return { ok: false, reason: 'CODEOWNERS not found' };

  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, reason: 'CODEOWNERS unreadable: ' + e.message };
  }

  const lines = text.split(/\r?\n/);
  // Markers must be on their OWN line: a comment line whose only content is the
  // marker token (e.g. "# MONEYPATH-START"). Anchored match, NOT substring —
  // otherwise prose that mentions the marker name (like this file's own header
  // comment) would be mistaken for the marker. Caught in dev: a substring match
  // hit the descriptive comment and reported the block "malformed".
  const isMarker = (line, marker) => {
    const stripped = line.replace(/^#+/, '').trim();
    return stripped === marker;
  };
  const begin = lines.findIndex((l) => isMarker(l, BEGIN));
  const end = lines.findIndex((l) => isMarker(l, END));
  if (begin === -1 || end === -1 || end <= begin) {
    return { ok: false, reason: 'money-path:begin/end block missing or malformed' };
  }

  const globs = [];
  for (let i = begin + 1; i < end; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    const token = raw.split(/\s+/)[0];
    if (token) globs.push(normalize(token));
  }

  if (globs.length === 0) return { ok: false, reason: 'money-path block present but empty' };
  return { ok: true, globs, file };
}

export function matchesGlob(normalizedPath, glob) {
  if (glob.endsWith('/')) {
    return normalizedPath === glob.slice(0, -1) || normalizedPath.startsWith(glob);
  }
  return normalizedPath === glob;
}

/**
 * Classify a list of changed files.
 * @param {string[]} changedFiles
 * @param {string} [overridePath] - explicit CODEOWNERS path (tests)
 * @returns {{moneyPath:boolean, reason:string, matched:string[], failClosed:boolean}}
 */
export function classify(changedFiles, overridePath) {
  const parsed = parseMoneyGlobs(overridePath);
  if (!parsed.ok) {
    return {
      moneyPath: true,
      failClosed: true,
      matched: [],
      reason: 'FAIL-CLOSED: ' + parsed.reason + ' -> treating as money-path (human review required)',
    };
  }

  const files = (changedFiles || []).map(normalize).filter(Boolean);
  if (files.length === 0) {
    return {
      moneyPath: true,
      failClosed: true,
      matched: [],
      reason: 'FAIL-CLOSED: no changed files supplied -> cannot prove non-money, requiring human',
    };
  }

  const matched = [];
  for (const f of files) {
    for (const g of parsed.globs) {
      if (matchesGlob(f, g)) { matched.push(f); break; }
    }
  }

  if (matched.length > 0) {
    return {
      moneyPath: true,
      failClosed: false,
      matched,
      reason: 'money-path files changed: ' + matched.join(', '),
    };
  }
  return {
    moneyPath: false,
    failClosed: false,
    matched: [],
    reason: 'no money-path files among ' + files.length + ' changed file(s)',
  };
}

// ---- CLI ----
function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

function main() {
  let args = process.argv.slice(2);

  // --field <key> mode: print ONLY the bare field value (true|false|<string>) on a
  // single line, nothing else. This is what CI Actions should use — it removes the
  // fragile `node -e JSON.parse(stdout)` second-parse layer that could fail-OPEN if
  // any stray stdout (a warning, the symlink no-op) corrupted the JSON. Caught by the
  // QA adversary on its first shadow run (EDM-612), reproduced + confirmed.
  let field = null;
  const fi = args.indexOf('--field');
  if (fi !== -1) {
    field = args[fi + 1];
    args = args.slice(0, fi).concat(args.slice(fi + 2));
  }

  let files;
  if (args.length === 1 && args[0] === '-') {
    files = readStdin().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } else {
    files = args;
  }
  const result = classify(files);

  if (field) {
    // Bare value, single line, no surrounding JSON. For moneyPath this is exactly
    // "true" or "false". The Action treats anything that is NOT the literal "false"
    // as money-path (fail-closed): an empty/garbled value can never read as non-money.
    const v = result[field];
    process.stdout.write(String(v) + '\n');
    process.exit(0);
  }

  process.stdout.write(JSON.stringify(result) + '\n');
  process.exit(0);
}

// Run as CLI only when invoked directly (not when imported by tests).
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
