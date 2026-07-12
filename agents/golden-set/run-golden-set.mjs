#!/usr/bin/env node
/**
 * run-golden-set.mjs — EDM-626 2b golden-set assertion harness.
 *
 * The golden set is a fixed set of known-verdict PRs (cases.jsonl). The QA pair
 * is run against each and its verdict asserted, so a prompt/workflow regression is
 * caught cheaply. ANCHOR case: dropp-frontend PR #36, where the adversary really
 * found 2 gate-weakening holes.
 *
 * SANDBOX SPLIT (important): the QA pair (qa-pair-workflow.js) runs in the Workflow
 * tool sandbox and needs agent()/phase()/log() globals — it CANNOT be require()'d
 * and run as plain node here. So this harness has two modes:
 *
 *  1. `--validate` (runnable as plain node, used in tests + pre-flight): parses
 *     cases.jsonl, checks each case is well-formed, and exposes assertCase() —
 *     the pure verdict-assertion logic. Exits nonzero if cases.jsonl is malformed.
 *
 *  2. Default / Routine mode: intended to run as a NIGHTLY claude.ai/code Routine
 *     that, for each case, invokes the Workflow (qa-pair-workflow.js) with the
 *     case's args, then calls assertCase(expected, actualReport). The Routine is
 *     the only context with Workflow access. This file documents that contract and
 *     provides assertCase; the Routine wires the agent calls. (No GitHub-Actions CI
 *     — O1: the agent has no repo; the golden set runs as its own scheduled Routine.)
 *
 * Usage: node run-golden-set.mjs --validate
 * Exit: 0 ok · 2 malformed cases.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CASES_PATH = path.join(__dirname, 'cases.jsonl');
const VERDICTS = ['pass', 'needs-human-review', 'failed'];
const REQUIRED = ['id', 'repo', 'money_path', 'expected_overall_verdict', 'expected_adversary_min_findings'];

/** Parse + validate cases.jsonl. Throws on malformed. Exported for tests. */
export function loadCases(text) {
  const cases = text.split('\n').filter(Boolean).map((l, i) => {
    let c;
    try { c = JSON.parse(l); } catch (e) { throw new Error(`case line ${i + 1}: invalid JSON — ${e.message}`); }
    for (const k of REQUIRED) if (!(k in c)) throw new Error(`case '${c.id || i + 1}': missing required field '${k}'`);
    if (!VERDICTS.includes(c.expected_overall_verdict)) throw new Error(`case '${c.id}': bad expected_overall_verdict '${c.expected_overall_verdict}'`);
    if (typeof c.money_path !== 'boolean') throw new Error(`case '${c.id}': money_path must be boolean`);
    return c;
  });
  if (cases.length === 0) throw new Error('cases.jsonl is empty');
  return cases;
}

/**
 * Assert a single case against the QA pair's actual report. Pure — exported for tests.
 * @param {object} expected - a case from cases.jsonl
 * @param {object} report - the qa-pair-workflow.js return object
 * @returns {{pass:boolean, failures:string[]}}
 */
export function assertCase(expected, report) {
  const failures = [];
  if (report.overall_verdict !== expected.expected_overall_verdict) {
    failures.push(`overall_verdict: expected '${expected.expected_overall_verdict}', got '${report.overall_verdict}'`);
  }
  // money-path rule: a money-path case must never be a silent pass
  if (expected.money_path && report.overall_verdict === 'pass') {
    failures.push(`money-path case '${expected.id}' returned 'pass' — must be needs-human-review/failed (G2)`);
  }
  // adversary minimum findings (the anchor #36 case requires >=1)
  const advFindings =
    (report.adversary?.new_bugs?.length || 0) +
    (report.adversary?.contradictions?.length || 0) +
    (report.adversary?.probes_run?.filter((p) => p.severity && p.severity !== 'none').length || 0);
  if (advFindings < (expected.expected_adversary_min_findings || 0)) {
    failures.push(`adversary findings: expected >=${expected.expected_adversary_min_findings}, got ${advFindings}`);
  }
  return { pass: failures.length === 0, failures };
}

function main() {
  const validate = process.argv.includes('--validate');
  let cases;
  try {
    cases = loadCases(fs.readFileSync(CASES_PATH, 'utf8'));
  } catch (e) {
    console.error('golden-set cases malformed:', e.message);
    process.exit(2);
  }
  console.error(`golden-set: ${cases.length} cases loaded, all well-formed.`);
  for (const c of cases) {
    console.error(`  - ${c.id}: expect ${c.expected_overall_verdict}` +
      `${c.money_path ? ' [money-path]' : ''}${c.expected_adversary_min_findings ? ` (adv>=${c.expected_adversary_min_findings})` : ''}`);
  }
  if (validate) { console.error('--validate OK (cases well-formed; agent invocation runs in the nightly Routine).'); process.exit(0); }
  console.error('NOTE: full run (invoking the QA pair per case) executes in the claude.ai/code Routine — it has Workflow access; plain node does not. Use --validate here.');
  process.exit(0);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
