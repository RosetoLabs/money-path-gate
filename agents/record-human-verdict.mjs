#!/usr/bin/env node
/**
 * record-human-verdict.mjs — EDM-626 2b shadow agreement backfill.
 *
 * The QA pair (qa-pair-workflow.js) emits an agreement-log record per PR with
 * human_verdict/agree = null. After a roster human does their OWN dogfood and
 * decides pass | needs-human-review | failed, run this to backfill it and compute
 * agreement. Agreement rate over these records is the PRIMARY shadow-exit signal
 * (eng-review + outside-voice: cheaper/faster than escape rate).
 *
 * Usage:
 *   node record-human-verdict.mjs <repo> <pr_number> <human_verdict> [--at <iso8601>]
 *   e.g. node record-human-verdict.mjs RosetoLabs/dropp-frontend 36 needs-human-review
 *
 * Log path (sibling): shadow-agreement-log.jsonl  (one JSON object per line).
 * Matches the LATEST agent record for (repo, pr_number) that still has
 * human_verdict === null; sets human_verdict, human_verdict_at, and agree.
 *
 * Exit codes: 0 ok · 2 usage error · 3 no matching open agent record.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERDICTS = ['pass', 'needs-human-review', 'failed'];
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.join(__dirname, 'shadow-agreement-log.jsonl');

/**
 * Pure backfill: given the parsed log lines + a target, return the updated lines
 * (or throw). Exported for unit tests — no fs, no clock.
 * @param {object[]} records - parsed agreement-log objects (mutated copies returned)
 * @param {{repo:string, prNumber:number, humanVerdict:string, at:string}} t
 * @returns {{records:object[], updatedIndex:number}}
 */
export function backfill(records, t) {
  if (!VERDICTS.includes(t.humanVerdict)) {
    throw new Error(`invalid human_verdict '${t.humanVerdict}' (must be one of ${VERDICTS.join(' | ')})`);
  }
  // newest-first match on (repo, pr) with human_verdict still null
  let idx = -1;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.repo === t.repo && Number(r.pr_number) === Number(t.prNumber) && (r.human_verdict === null || r.human_verdict === undefined)) {
      idx = i; break;
    }
  }
  if (idx === -1) throw new Error(`no open agent record for ${t.repo}#${t.prNumber} (already backfilled, or agent never ran)`);
  const out = records.map((r) => ({ ...r }));
  out[idx].human_verdict = t.humanVerdict;
  out[idx].human_verdict_at = t.at;
  out[idx].agree = out[idx].agent_verdict === t.humanVerdict;
  return { records: out, updatedIndex: idx };
}

/** Agreement-rate summary over backfilled records. Exported for the golden set / dashboards. */
export function agreementSummary(records) {
  const scored = records.filter((r) => r.agree === true || r.agree === false);
  const agreed = scored.filter((r) => r.agree === true).length;
  const moneyScored = scored.filter((r) => r.money_path);
  // money-path false-pass: agent said pass but human said it was NOT pass (failed/needs-review) on a money PR
  const moneyFalsePass = scored.filter((r) => r.money_path && r.agent_verdict === 'pass' && r.human_verdict !== 'pass').length;
  return {
    n: scored.length,
    agreement_rate: scored.length ? agreed / scored.length : null,
    money_path_n: moneyScored.length,
    money_path_false_pass: moneyFalsePass,
  };
}

function main() {
  const args = process.argv.slice(2);
  const atFlag = args.indexOf('--at');
  let at = null;
  if (atFlag !== -1) { at = args[atFlag + 1]; args.splice(atFlag, 2); }
  const [repo, prNumber, humanVerdict] = args;
  if (!repo || !prNumber || !humanVerdict) {
    console.error('usage: node record-human-verdict.mjs <repo> <pr_number> <pass|needs-human-review|failed> [--at <iso8601>]');
    process.exit(2);
  }
  // Caller stamps the clock (kept out of backfill() so that fn stays pure/testable).
  at = at || new Date().toISOString();
  let records = [];
  if (fs.existsSync(LOG_PATH)) {
    records = fs.readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  let result;
  try {
    result = backfill(records, { repo, prNumber, humanVerdict, at });
  } catch (e) {
    console.error('backfill failed:', e.message);
    process.exit(3);
  }
  fs.writeFileSync(LOG_PATH, result.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const s = agreementSummary(result.records);
  console.error(`backfilled ${repo}#${prNumber} → ${humanVerdict} (agree=${result.records[result.updatedIndex].agree}). ` +
    `Agreement: ${s.n ? (s.agreement_rate * 100).toFixed(0) + '%' : 'n/a'} over n=${s.n} | money-path n=${s.money_path_n} false-pass=${s.money_path_false_pass}`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
