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
 * EDM-621 fix #2 — new-dir audit membership check.
 *
 * Decides whether a directory path is covered by the MONEYPATH block, using the
 * SAME parser as classify() — NOT a raw `grep` over the whole CODEOWNERS file.
 * The audit YAML previously did `grep -qF "$dir" .github/CODEOWNERS`, an
 * UNANCHORED substring match over the ENTIRE file: a new money dir whose name
 * happened to appear in a comment, or in the non-money auth/infra section, was
 * treated as "listed" and the new-dir alert never fired — so a new money
 * surface could merge unflagged AND unaudited (both compensating controls fail
 * together). Here "listed" means: the dir matches a glob INSIDE the MONEYPATH
 * block. A dir that appears elsewhere in CODEOWNERS is NOT listed.
 *
 * @param {string} dir - a directory path, e.g. "routes/refund/" (trailing / optional)
 * @param {string} [overridePath] - explicit CODEOWNERS path (tests)
 * @returns {{listed:boolean, failClosed:boolean, reason:string}}
 *   failClosed=true when the block can't be parsed — caller should treat an
 *   unparseable rulebook as "alert" (can't prove the dir is covered).
 */
export function isDirListedInMoneyBlock(dir, overridePath) {
  const parsed = parseMoneyGlobs(overridePath);
  if (!parsed.ok) {
    return { listed: false, failClosed: true, reason: 'FAIL-CLOSED: ' + parsed.reason };
  }
  const d = normalize(dir);
  // A dir is "listed" if it equals a money glob (dir form), is a prefix-child of
  // one, or a money glob sits under it. We reuse matchesGlob both directions so
  // "routes/payment/" listed covers a new "routes/payment/sub/" and vice-versa.
  const dWithSlash = d.endsWith('/') ? d : d + '/';
  for (const g of parsed.globs) {
    const gNorm = normalize(g);
    if (matchesGlob(d, gNorm)) return { listed: true, failClosed: false, reason: 'dir matches money glob ' + gNorm };
    // money glob is a child of this dir (dir is an ancestor money root)
    if (matchesGlob(gNorm.replace(/\/$/, ''), dWithSlash)) return { listed: true, failClosed: false, reason: 'money glob ' + gNorm + ' lives under ' + dWithSlash };
    if (gNorm === dWithSlash || gNorm === d) return { listed: true, failClosed: false, reason: 'exact block entry ' + gNorm };
  }
  return { listed: false, failClosed: false, reason: 'dir ' + d + ' not covered by the MONEYPATH block' };
}

/**
 * EDM-621 fix #1 — dogfooded-by trailer validation (anti-bypass).
 *
 * The audit YAML previously did `grep -iqE '^[[:space:]]*dogfooded-by:[[:space:]]*\S'`
 * over the WHOLE commit message. That accepts a commit whose SUBJECT line is
 * `dogfooded-by: x merged this` (keyword-as-subject + prose) and junk values
 * like `dogfooded-by: .` (single char) as reviewed. A dev could satisfy the
 * auditor without a real review. This requires it as an actual git TRAILER —
 * in the LAST paragraph (trailer block) of the message, not the subject/body —
 * AND validates the value against the known roster.
 *
 * SQUASH-MERGE AWARE (EDM-621 v1.2.1): the original v1.2.0 rule only accepted
 * a trailer in the SINGLE final block. But GitHub squash-merge concatenates the
 * squashed commits' messages and appends its OWN `Co-authored-by:` block, so a
 * legitimate `dogfooded-by:` ends up in a MIDDLE trailer block, never the last.
 * The v1.2.0 auditor therefore false-fired on every money-path SQUASH merge (the
 * default merge mode) — caught live when it opened a false "un-reviewed" issue on
 * the very PR that shipped v1.2.0. Fix: accept a well-formed dogfooded-by trailer
 * in ANY trailer block, while STILL rejecting it in the subject or a prose body
 * (the bypass we closed in v1.2.0 stays closed).
 *
 * Definition used (dependency-free, squash-robust): a "trailer block" is any
 * maximal contiguous run of trailer-form (`Key: value`) lines that is preceded
 * by a blank line OR the start of the message. The subject line (line 0, not
 * preceded by a blank) is never a trailer block. A run that contains any
 * non-trailer (prose) line is not a trailer block. We collect every trailer
 * block and look for dogfooded-by in any of them.
 *
 * @param {string} commitMsg - full commit message (subject + body + trailers)
 * @param {string[]} [roster] - allowed reviewer names (case-insensitive). If
 *   omitted/empty, any non-trivial (>=2 char) value passes — value-presence only.
 * @returns {{reviewed:boolean, by:string|null, reason:string}}
 */
export function parseDogfootedByTrailer(commitMsg, roster) {
  const msg = String(commitMsg || '').replace(/\r\n/g, '\n');
  const lines = msg.split('\n');
  const TRAILER_RE = /^([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/;

  // Collect all trailer lines that live inside a valid trailer block. A block
  // starts after a blank line (or at message start) and is a contiguous run of
  // trailer-form lines; the run ends at the next blank line. A block is only
  // valid if it does NOT start at line 0 (the subject is never a trailer) — i.e.
  // it must be preceded by at least one blank line. This rejects a subject-line
  // keyword and a prose paragraph, but accepts every mid-message trailer block a
  // squash merge produces.
  const trailerLines = [];
  let idx = 0;
  while (idx < lines.length) {
    if (lines[idx].trim() === '') { idx++; continue; }
    // start of a non-blank run at position `runStart`
    const runStart = idx;
    const run = [];
    let allTrailers = true;
    while (idx < lines.length && lines[idx].trim() !== '') {
      if (!TRAILER_RE.test(lines[idx])) allTrailers = false;
      run.push(lines[idx]);
      idx++;
    }
    // A run is a trailer block iff: every line is trailer-form AND it does not
    // begin at line 0 (must be separated from the subject/body by a blank line).
    if (allTrailers && runStart > 0) {
      trailerLines.push(...run);
    }
  }

  for (const line of trailerLines) {
    const m = line.match(TRAILER_RE);
    if (!m) continue;
    if (m[1].toLowerCase() !== 'dogfooded-by') continue;
    const value = m[2].trim();
    if (value.length < 2) {
      return { reviewed: false, by: null, reason: `dogfooded-by trailer present but value '${value}' too short (need a real name)` };
    }
    if (roster && roster.length) {
      const hit = roster.find((r) => r.toLowerCase() === value.toLowerCase());
      if (!hit) {
        return { reviewed: false, by: value, reason: `dogfooded-by '${value}' is not a known roster member` };
      }
      return { reviewed: true, by: hit, reason: `dogfooded-by trailer by roster member ${hit}` };
    }
    return { reviewed: true, by: value, reason: `dogfooded-by trailer by ${value}` };
  }
  return { reviewed: false, by: null, reason: 'no dogfooded-by git trailer in any trailer block' };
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

  // EDM-621 subcommands for the audit YAML — keep ALL parsing logic in this one
  // tested module (the bash reimplementation is exactly how fixes #1 and #2
  // drifted apart). Each prints a single bare line for the Action to read.
  //
  //   --dir-listed <dir>            -> "listed" | "unlisted" | "fail-closed"
  //     reads cwd's .github/CODEOWNERS (the caller checkout), like classify().
  //   --trailer-reviewed <roster>   -> "true" | "false"   (commit msg on stdin)
  //     roster = comma-separated names; empty string => presence-only check.
  const dl = args.indexOf('--dir-listed');
  if (dl !== -1) {
    const dir = args[dl + 1];
    // Resolve CODEOWNERS the same way classify() does (cwd-based candidates).
    let coPath = null;
    for (const c of CODEOWNERS_CANDIDATES) { if (fs.existsSync(c)) { coPath = c; break; } }
    const r = isDirListedInMoneyBlock(dir, coPath || undefined);
    process.stdout.write((r.failClosed ? 'fail-closed' : (r.listed ? 'listed' : 'unlisted')) + '\n');
    process.exit(0);
  }
  const tr = args.indexOf('--trailer-reviewed');
  if (tr !== -1) {
    const rosterArg = args[tr + 1] || '';
    const roster = rosterArg.split(',').map((s) => s.trim()).filter(Boolean);
    const msg = readStdin();
    const r = parseDogfootedByTrailer(msg, roster);
    process.stdout.write((r.reviewed ? 'true' : 'false') + '\n');
    process.exit(0);
  }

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
