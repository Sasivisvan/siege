// ============================================
// SIEGE — Risk score evaluation on scripted sessions
// ============================================
// Drives the real HTTP API in-process (Express app +
// in-memory MongoDB): each simulated candidate starts the
// exam, uploads its derived telemetry in HMAC-signed batches,
// and the reviewer endpoint returns the server's risk score
// (model v3). The frozen v2 scorer and the hackathon v1
// weights score the same stored events for comparison.
//
// Sets (server/src/sim/sets/index.ts):
//   tuning       scenarios.ts, seed 7, 9 profiles x 30; v2 and v3 tuned on it
//   heldout_v1   heldout.ts, 15 behaviours x 30; held out for v2, v3 tuned on it
//   + any set added later with defineSet (e.g. a blind held-out set)
//
//   npm run eval:risk                 score every set, write docs/results/*,
//                                     fail if any number differs from
//                                     docs/results/expected/<set>.json, and
//                                     check the committed v2 record
//                                     (docs/results/expected/risk_eval_expected.json)
//   npm run eval:set -- <name>        score one set (first run writes its expected file)
//   npm run eval:risk:update          rewrite the expected files (review the diff)
// ============================================

// NODE_ENV=test is set by the npm script (imports are hoisted above any assignment here).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../app.js';
import { User } from '../models/User.js';
import { Exam } from '../models/Exam.js';
import { generateToken } from '../middleware/auth.js';
import { scoreEvents } from '../../../ai/risk-engine/scorer.js';
import { scoreEventsV3, MODEL_V3 } from '../../../ai/risk-engine/scorerV3.js';
import { FROZEN_MODEL, FROZEN_MODEL_V3, V1_AUTO_FLAG, changedModelFiles, changedModelFilesV3, v1Score } from './frozen.js';
import { auc, bootstrapAuc, mean, quantile, round, wilson, type AucCi } from './metrics.js';
import { compareExpected, stringifyCompact } from './drift.js';
import { SETS } from './sets/index.js';
import type { ScenarioSet, ScenarioSession, SetStatus } from './behaviour/sets.js';
import type { TelemetryEvent } from './behaviour/render.js';
import { HELDOUT_SEED, HELDOUT_PER_VARIANT } from './heldout.js';
import { TUNING_SEED, TUNING_PER_PROFILE } from './sets/tuning.js';

const BOOTSTRAP = { resamples: 2000, seed: 12345 };
const V2_THRESHOLD = FROZEN_MODEL.threshold;
const V3_THRESHOLD = FROZEN_MODEL_V3.threshold;
const SWEEP = [20, 30, 40, 50, 60, 80];

const RESULTS_DIR = path.resolve(__dirname, '../../../docs/results');
const EXPECTED_DIR = path.join(RESULTS_DIR, 'expected');
/** The v2-era expected file (commit 9617f1f). Never rewritten: the v2 numbers must keep reproducing. */
const V2_RECORD_FILE = path.join(EXPECTED_DIR, 'risk_eval_expected.json');

interface Row {
  group: string;
  honest: boolean;
  v3: number;
  v2: number;
  v1: number;
  degraded: boolean;
  attributedV3: Record<string, number>;
  attributedV2: Record<string, number>;
}

// ------------------------------------------------------------
// Run sessions through the API
// ------------------------------------------------------------

interface Ctx { examId: string; recToken: string; n: number; latencies: number[] }

async function runThroughApi(sessions: ScenarioSession[], ctx: Ctx): Promise<Row[]> {
  const rows: Row[] = [];
  let apiMismatches = 0;
  for (const s of sessions) {
    ctx.n++;
    const [cand] = await User.insertMany([{ email: `c${ctx.n}@eval.dev`, password: 'x'.repeat(60), name: `c${ctx.n}`, role: 'candidate' }]);
    const token = generateToken({ userId: cand._id.toString(), email: cand.email, role: 'candidate' });

    const start = await request(app).post(`/api/exams/${ctx.examId}/start`).set('Authorization', `Bearer ${token}`);
    if (start.status !== 201) throw new Error(`start failed: ${start.status} ${JSON.stringify(start.body)}`);
    const { sessionId, hmacSecret } = start.body.data;

    // Scripts use timestamps relative to 0; shift them to "now" like a live client.
    const t0 = Date.now();
    const events: TelemetryEvent[] = s.events.map((e) => ({ ...e, timestamp: t0 + e.timestamp }));
    // the client flushes every 10 s; batch in chunks of 5 events
    for (let b = 0; b < events.length; b += 5) {
      const body = JSON.stringify({ sessionId, events: events.slice(b, b + 5) });
      const sig = crypto.createHmac('sha256', hmacSecret).update(body).digest('hex');
      const t = process.hrtime.bigint();
      const res = await request(app).post('/api/telemetry').set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json').set('X-HMAC-Signature', sig).send(body);
      ctx.latencies.push(Number(process.hrtime.bigint() - t) / 1e6);
      if (res.status !== 200) throw new Error(`telemetry failed: ${res.status} ${JSON.stringify(res.body)}`);
    }

    const risk = await request(app).get(`/api/sessions/${sessionId}/risk`).set('Authorization', `Bearer ${ctx.recToken}`);
    const v3: number = risk.body.data.totalRisk;
    // The API result must equal the shared v3 scorer on the same events.
    const local = scoreEventsV3(events);
    if (v3 !== local.totalRisk) apiMismatches++;
    const v2 = scoreEvents(events);
    rows.push({
      group: s.group, honest: s.honest, v3, v2: v2.totalRisk, v1: v1Score(events),
      degraded: local.evidenceQuality.degraded,
      attributedV3: Object.fromEntries(local.breakdown.map((b) => [b.signal, b.attributedRisk])),
      attributedV2: Object.fromEntries(v2.breakdown.map((b) => [b.eventType, b.attributedRisk])),
    });
  }
  if (apiMismatches) throw new Error(`${apiMismatches} sessions: API score differs from scoreEventsV3() on the same events`);
  return rows;
}

// ------------------------------------------------------------
// Summaries
// ------------------------------------------------------------

const ci = (c: AucCi) => ({ auc: round(c.auc, 3), ci95: [round(c.lo, 3), round(c.hi, 3)] });

function flaggedAt(rows: Row[], key: 'v3' | 'v2' | 'v1', t: number) {
  const hon = rows.filter((r) => r.honest);
  const sus = rows.filter((r) => !r.honest);
  const h = hon.filter((r) => r[key] >= t).length;
  const s = sus.filter((r) => r[key] >= t).length;
  const wh = wilson(h, hon.length);
  const ws = wilson(s, sus.length);
  return {
    threshold: t,
    honestFlagged: h, honestTotal: hon.length, honestRateCi95: [round(wh.lo, 3), round(wh.hi, 3)],
    cheatingFlagged: s, cheatingTotal: sus.length, cheatingRateCi95: [round(ws.lo, 3), round(ws.hi, 3)],
  };
}

function topSignals(rs: Row[], key: 'attributedV3' | 'attributedV2') {
  const sums: Record<string, number> = {};
  for (const r of rs) for (const [t, x] of Object.entries(r[key])) sums[t] = (sums[t] ?? 0) + x;
  return Object.entries(sums)
    .map(([t, x]) => ({ signal: t, meanPoints: round(x / rs.length, 1) }))
    .sort((a, b) => b.meanPoints - a.meanPoints || a.signal.localeCompare(b.signal))
    .slice(0, 3);
}

function summarise(rows: Row[], groups: ScenarioSet['groups']) {
  const hon = rows.filter((r) => r.honest);
  const sus = rows.filter((r) => !r.honest);
  // Scorer order v2, v1, v3: the resample indices do not depend on the number of
  // scorers, so the v2 and v1 intervals are the same as in the v2-only evaluation.
  const boot = bootstrapAuc(
    [sus.map((r) => r.v2), sus.map((r) => r.v1), sus.map((r) => r.v3)],
    [hon.map((r) => r.v2), hon.map((r) => r.v1), hon.map((r) => r.v3)],
    BOOTSTRAP
  );
  const perBehaviour = groups.map((g) => {
    const rs = rows.filter((r) => r.group === g.name);
    const v3 = rs.map((r) => r.v3);
    return {
      behaviour: g.name,
      group: g.honest ? 'honest' : 'cheating',
      ...(g.description ? { description: g.description } : {}),
      n: rs.length,
      v3: {
        mean: round(mean(v3), 1), min: Math.min(...v3), median: quantile(v3, 0.5), max: Math.max(...v3),
        flagged: v3.filter((x) => x >= V3_THRESHOLD).length,
        degradedEvidence: rs.filter((r) => r.degraded).length,
      },
      v2: { mean: round(mean(rs.map((r) => r.v2)), 1), flagged: rs.filter((r) => r.v2 >= V2_THRESHOLD).length },
      v1: { mean: round(mean(rs.map((r) => r.v1)), 1), flagged: rs.filter((r) => r.v1 >= V2_THRESHOLD).length },
      topSignalsV3: topSignals(rs, 'attributedV3'),
      topSignalsV2: topSignals(rs, 'attributedV2'),
    };
  });
  return {
    sessions: rows.length,
    honestSessions: hon.length,
    cheatingSessions: sus.length,
    v3: {
      ...ci(boot.perScorer[2]),
      threshold: V3_THRESHOLD,
      atThreshold: flaggedAt(rows, 'v3', V3_THRESHOLD),
      thresholdSweep: SWEEP.map((t) => flaggedAt(rows, 'v3', t)),
      honestMax: Math.max(...hon.map((r) => r.v3)),
      cheatingMin: Math.min(...sus.map((r) => r.v3)),
      degradedEvidence: { honest: hon.filter((r) => r.degraded).length, cheating: sus.filter((r) => r.degraded).length },
    },
    v2: {
      ...ci(boot.perScorer[0]),
      threshold: V2_THRESHOLD,
      atThreshold: flaggedAt(rows, 'v2', V2_THRESHOLD),
      thresholdSweep: SWEEP.map((t) => flaggedAt(rows, 'v2', t)),
    },
    v1: {
      ...ci(boot.perScorer[1]),
      atThreshold: flaggedAt(rows, 'v1', V2_THRESHOLD),
      atV1AutoFlag: flaggedAt(rows, 'v1', V1_AUTO_FLAG),
    },
    differences: {
      v3MinusV2: ci(boot.diff(2, 0)),
      v3MinusV1: ci(boot.diff(2, 1)),
      v2MinusV1: ci(boot.diff(0, 1)),
    },
    perBehaviour,
  };
}

type Summary = ReturnType<typeof summarise>;

/**
 * The v2-era summary, unchanged from commit 9617f1f, used only to check that the
 * committed v2 numbers (risk_eval_expected.json) still reproduce exactly.
 */
function summariseV2Record(rows: Row[], groups: ScenarioSet['groups']) {
  const hon = rows.filter((r) => r.honest);
  const sus = rows.filter((r) => !r.honest);
  const boot = bootstrapAuc([sus.map((r) => r.v2), sus.map((r) => r.v1)], [hon.map((r) => r.v2), hon.map((r) => r.v1)], BOOTSTRAP);
  const at = (key: 'v2' | 'v1', t: number) => flaggedAt(rows, key, t);
  const perBehaviour = groups.map((g) => {
    const rs = rows.filter((r) => r.group === g.name);
    const v2 = rs.map((r) => r.v2);
    const v1 = rs.map((r) => r.v1);
    return {
      behaviour: g.name,
      group: g.honest ? 'honest' : 'cheating',
      ...(g.description ? { description: g.description } : {}),
      n: rs.length,
      v2: { mean: round(mean(v2), 1), min: Math.min(...v2), median: quantile(v2, 0.5), max: Math.max(...v2), flagged: v2.filter((x) => x >= V2_THRESHOLD).length },
      v1: {
        mean: round(mean(v1), 1),
        flaggedAtFrozenThreshold: v1.filter((x) => x >= V2_THRESHOLD).length,
        flaggedAtV1AutoFlag: v1.filter((x) => x >= V1_AUTO_FLAG).length,
      },
      topSignals: topSignals(rs, 'attributedV2'),
    };
  });
  return {
    sessions: rows.length,
    honestSessions: hon.length,
    cheatingSessions: sus.length,
    v2: {
      ...ci(boot.perScorer[0]),
      atFrozenThreshold: at('v2', V2_THRESHOLD),
      thresholdSweep: SWEEP.map((t) => at('v2', t)),
      honestMax: Math.max(...hon.map((r) => r.v2)),
      cheatingMin: Math.min(...sus.map((r) => r.v2)),
    },
    v1: {
      ...ci(boot.perScorer[1]),
      atFrozenThreshold: at('v1', V2_THRESHOLD),
      atV1AutoFlag: at('v1', V1_AUTO_FLAG),
      honestMean: round(mean(hon.map((r) => r.v1)), 1),
      honestAtOrAbove60: hon.filter((r) => r.v1 >= 60).length,
      honestAt100: hon.filter((r) => r.v1 >= 100).length,
    },
    aucDifferenceV2MinusV1: ci(boot.diff01!),
    perBehaviour,
  };
}

function perSessionScores(rows: Row[], keys: Array<'v3' | 'v2' | 'v1'>) {
  const out: Record<string, Record<string, number[]>> = {};
  for (const r of rows) {
    out[r.group] ??= Object.fromEntries(keys.map((k) => [k, []]));
    for (const k of keys) out[r.group][k].push(r[k]);
  }
  return out;
}

/** Legacy sets: AUC when the same behaviour is rendered on one live timeline instead of replayed clip by clip. */
function liveDiagnostic(set: ScenarioSet) {
  if (!set.liveSessions) return undefined;
  const live = set.liveSessions();
  const pos = live.filter((s) => !s.honest);
  const neg = live.filter((s) => s.honest);
  const a = (f: (e: TelemetryEvent[]) => number) => round(auc(pos.map((s) => f(s.events)), neg.map((s) => f(s.events))), 3);
  return { v3Auc: a((e) => scoreEventsV3(e).totalRisk), v2Auc: a((e) => scoreEvents(e).totalRisk) };
}

// ------------------------------------------------------------
// Markdown
// ------------------------------------------------------------

const STATUS_LINE: Record<SetStatus, string> = {
  tuning: '**SEEN data.** The v2 weights and threshold were chosen on these sessions, and the v3 model was tuned on them too, so all numbers here are optimistic.',
  seen: '**SEEN data for v3.** This set was held out for v2 (frozen in e3ab800) and scored once for it; the v3 model was then tuned on it, so its v3 numbers are optimistic. The v2 and v1 numbers are unchanged from the v2 held-out evaluation.',
  blind: '**BLIND set.** Written after the v3 freeze and never used to tune any model.',
};

const pctStr = (k: number, n: number) => `${k}/${n} (${round((100 * k) / n, 1)}%)`;
const ciStr = (c: number[]) => `${c[0]} to ${c[1]}`;
const rateCi = (c: number[]) => `${round(100 * c[0], 1)}-${round(100 * c[1], 1)}%`;

function markdown(set: ScenarioSet, s: Summary, method: string, live?: { v3Auc: number; v2Auc: number }) {
  const row = (name: string, c: { auc: number; ci95: number[] }, f: ReturnType<typeof flaggedAt>) =>
    `| ${name} | ${c.auc} [${ciStr(c.ci95)}] | ${pctStr(f.honestFlagged, f.honestTotal)} [${rateCi(f.honestRateCi95)}] | ${pctStr(f.cheatingFlagged, f.cheatingTotal)} [${rateCi(f.cheatingRateCi95)}] |`;
  const slipped = s.perBehaviour.filter((p) => p.group === 'cheating' && p.v3.flagged < p.n);
  const falseFlags = s.perBehaviour.filter((p) => p.group === 'honest' && p.v3.flagged > 0);
  return [
    `# Risk score on the ${set.title.toLowerCase()} (\`${set.name}\`)`,
    '',
    `Generated by \`npm run eval:risk\` (${s.sessions} sessions: ${s.honestSessions} honest, ${s.cheatingSessions} cheating, ${set.groups.length} behaviours; ${JSON.stringify(set.reproducibility)}).`,
    '',
    STATUS_LINE[set.status],
    '',
    `Provenance: ${set.provenance}`,
    '',
    method,
    '',
    '| Scorer | ROC AUC [95% CI] | Honest flagged [95% CI] | Cheating flagged [95% CI] |',
    '|---|---|---|---|',
    row(`**v3** (frozen), score >= ${V3_THRESHOLD}`, s.v3, s.v3.atThreshold),
    row(`v2 (frozen e3ab800), score >= ${V2_THRESHOLD}`, s.v2, s.v2.atThreshold),
    row(`v1 hackathon weights, score >= ${V2_THRESHOLD}`, s.v1, s.v1.atThreshold),
    row(`v1 at its own auto-flag (>= ${V1_AUTO_FLAG})`, s.v1, s.v1.atV1AutoFlag),
    '',
    `Paired bootstrap AUC differences: v3 - v2 ${s.differences.v3MinusV2.auc} [${ciStr(s.differences.v3MinusV2.ci95)}], ` +
      `v3 - v1 ${s.differences.v3MinusV1.auc} [${ciStr(s.differences.v3MinusV1.ci95)}], v2 - v1 ${s.differences.v2MinusV1.auc} [${ciStr(s.differences.v2MinusV1.ci95)}].`,
    '',
    `Degraded camera evidence (v3 evidence-quality flag, e.g. low light): ${s.v3.degradedEvidence.honest}/${s.honestSessions} honest and ${s.v3.degradedEvidence.cheating}/${s.cheatingSessions} cheating sessions.`,
    '',
    '## Per behaviour',
    '',
    `| Behaviour | Group | n | v3 mean | v3 min | v3 median | v3 max | v3 flagged (>= ${V3_THRESHOLD}) | degraded | v2 mean | v2 flagged (>= ${V2_THRESHOLD}) | v1 flagged (>= ${V2_THRESHOLD}) | Top v3 signals (mean points) | What the script does |`,
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...s.perBehaviour.map((p) =>
      `| ${p.behaviour} | ${p.group} | ${p.n} | ${p.v3.mean} | ${p.v3.min} | ${p.v3.median} | ${p.v3.max} | ${p.v3.flagged}/${p.n} | ${p.v3.degradedEvidence}/${p.n} | ${p.v2.mean} | ${p.v2.flagged}/${p.n} | ${p.v1.flagged}/${p.n} | ` +
      `${p.topSignalsV3.map((t) => `${t.signal} ${t.meanPoints}`).join(', ')} | ${(p as { description?: string }).description ?? ''} |`
    ),
    '',
    `Cheating behaviours v3 misses at least once (score < ${V3_THRESHOLD}): ` +
      (slipped.length ? slipped.map((p) => `${p.behaviour} (${p.n - p.v3.flagged}/${p.n})`).join(', ') : 'none') + '.',
    '',
    'Honest behaviours v3 flags at least once: ' + (falseFlags.length ? falseFlags.map((p) => `${p.behaviour} (${p.v3.flagged}/${p.n})`).join(', ') : 'none') + '.',
    '',
    '| Threshold | v3 honest flagged | v3 cheating flagged | v2 honest flagged | v2 cheating flagged |',
    '|---|---|---|---|---|',
    ...SWEEP.map((t, i) => {
      const a = s.v3.thresholdSweep[i];
      const b = s.v2.thresholdSweep[i];
      return `| ${t} | ${a.honestFlagged}/${a.honestTotal} | ${a.cheatingFlagged}/${a.cheatingTotal} | ${b.honestFlagged}/${b.honestTotal} | ${b.cheatingFlagged}/${b.cheatingTotal} |`;
    }),
    '',
    ...(live
      ? [
          `Replay check: these legacy sessions were written as telemetry events and are replayed clip by clip (server/src/sim/behaviour/legacy.ts), which reproduces their events exactly. ` +
            `Rendered instead on one live timeline like a new set (overlapping behaviour merges, episode lengths quantised to the 1 s frame interval), the AUC would be v3 ${live.v3Auc} and v2 ${live.v2Auc} (point estimates, scored locally, diagnostic only).`,
          '',
        ]
      : []),
    'All sessions are scripted, not real candidates. The CIs cover resampling of these scripted sessions only, not the choice of which behaviours were scripted.',
    '',
  ].join('\n');
}

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------

function parseArgs() {
  const argv = process.argv.slice(2);
  const only: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--set' && argv[i + 1]) only.push(argv[++i]);
  return { update: argv.includes('--update'), only };
}

async function main() {
  const { update, only } = parseArgs();
  const changed = changedModelFiles();
  if (changed.length) {
    console.error(`The frozen v2 model changed (${changed.join(', ')}). The v2 numbers are only defined for it; see server/src/sim/frozen.ts.`);
    process.exit(1);
  }
  const changedV3 = changedModelFilesV3();
  if (changedV3.length || MODEL_V3.flag !== FROZEN_MODEL_V3.threshold) {
    console.error(`The frozen v3 model changed (${changedV3.join(', ') || 'threshold'}). Results are only defined for it; see server/src/sim/frozen.ts.`);
    process.exit(1);
  }
  const sets = only.length ? SETS.filter((s) => only.includes(s.name)) : SETS;
  const unknown = only.filter((n) => !SETS.some((s) => s.name === n));
  if (unknown.length) throw new Error(`Unknown set(s): ${unknown.join(', ')}. Registered: ${SETS.map((s) => s.name).join(', ')} (server/src/sim/sets/index.ts)`);

  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const wall0 = Date.now();
  let failures = 0;

  try {
    const recruiter = await User.create({ email: 'eval-rec@siege.dev', password: 'unused-pass', name: 'Eval', role: 'recruiter' });
    const recToken = generateToken({ userId: recruiter._id.toString(), email: recruiter.email, role: 'recruiter' });
    const exam = await Exam.create({
      title: 'Eval exam', description: 'risk eval', duration: 90, createdBy: recruiter._id, isPublished: true,
      questions: [{ type: 'mcq', title: 'q', description: 'q', points: 1, options: ['a', 'b'], correctOption: 0 }],
    });
    const ctx: Ctx = { examId: exam._id.toString(), recToken, n: 0, latencies: [] };

    const method =
      'Scripted sessions rendered by the raw-behaviour simulator through the client derivation code, then sent through the real API: ' +
      'POST /api/exams/:id/start, HMAC-signed POST /api/telemetry batches of 5, GET /api/sessions/:id/risk (server scores with v3). ' +
      'In-memory MongoDB, single process. Every API score was checked against scoreEventsV3() on the same events (0 mismatches); ' +
      'v2 (frozen scorer) and v1 (hackathon additive weights) score the same stored events. AUC 95% CIs: stratified percentile bootstrap, ' +
      `${BOOTSTRAP.resamples} resamples, seed ${BOOTSTRAP.seed}, paired across scorers; rate CIs: Wilson.`;

    const rowsBySet = new Map<string, Row[]>();
    for (const set of sets) {
      const rows = await runThroughApi(set.sessions(), ctx);
      rowsBySet.set(set.name, rows);
      const summary = summarise(rows, set.groups);
      const live = liveDiagnostic(set);
      const reproducible = {
        set: set.name,
        status: set.status,
        reproducibility: set.reproducibility,
        models: {
          v3: { frozenOn: FROZEN_MODEL_V3.frozenOn, files: FROZEN_MODEL_V3.files, threshold: V3_THRESHOLD },
          v2: { frozenOn: FROZEN_MODEL.frozenOn, files: FROZEN_MODEL.files, threshold: V2_THRESHOLD },
          v1: { autoFlag: V1_AUTO_FLAG },
        },
        bootstrap: BOOTSTRAP,
        ...summary,
        ...(live ? { liveTimelineDiagnostic: live } : {}),
        perSessionScores: perSessionScores(rows, ['v3', 'v2', 'v1']),
      };

      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(RESULTS_DIR, `${set.resultsName}.json`), JSON.stringify({ title: set.title, provenance: set.provenance, method, ...reproducible }, null, 2) + '\n');
      const md = markdown(set, summary, method, live);
      fs.writeFileSync(path.join(RESULTS_DIR, `${set.resultsName}.md`), md);
      console.log(md);

      const expectedFile = path.join(EXPECTED_DIR, `${set.name}.json`);
      if (update || !fs.existsSync(expectedFile)) {
        fs.mkdirSync(EXPECTED_DIR, { recursive: true });
        fs.writeFileSync(expectedFile, stringifyCompact(reproducible));
        console.log(`Wrote ${path.relative(process.cwd(), expectedFile)}${update ? '' : ' (first scoring of this set: commit it with the results)'}`);
      } else {
        const drifts = compareExpected(JSON.parse(JSON.stringify(reproducible)), JSON.parse(fs.readFileSync(expectedFile, 'utf8')));
        if (drifts.length) {
          failures++;
          console.error(`DRIFT in ${set.name}: ${drifts.length} value(s) differ from ${path.basename(expectedFile)}:`);
          for (const d of drifts.slice(0, 50)) console.error(`  ${d.path}: expected ${JSON.stringify(d.expected)}, got ${JSON.stringify(d.actual)}`);
        } else {
          console.log(`Drift check: all values match expected/${path.basename(expectedFile)}.`);
        }
      }
    }

    // The committed v2 record must still reproduce exactly (never rewritten).
    const tuning = rowsBySet.get('tuning');
    const heldout = rowsBySet.get('heldout_v1');
    if (tuning && heldout) {
      const byName = (n: string) => SETS.find((s) => s.name === n)!;
      const record = {
        model: { frozenOn: FROZEN_MODEL.frozenOn, files: FROZEN_MODEL.files, threshold: V2_THRESHOLD, v1AutoFlag: V1_AUTO_FLAG },
        bootstrap: BOOTSTRAP,
        tuning: { seed: TUNING_SEED, perProfile: TUNING_PER_PROFILE, ...summariseV2Record(tuning, byName('tuning').groups) },
        heldout: { baseSeed: HELDOUT_SEED, perVariant: HELDOUT_PER_VARIANT, ...summariseV2Record(heldout, byName('heldout_v1').groups) },
        perSessionScores: { tuning: perSessionScores(tuning, ['v2', 'v1']), heldout: perSessionScores(heldout, ['v2', 'v1']) },
      };
      const drifts = compareExpected(JSON.parse(JSON.stringify(record)), JSON.parse(fs.readFileSync(V2_RECORD_FILE, 'utf8')));
      if (drifts.length) {
        failures++;
        console.error(`DRIFT in the v2 record: ${drifts.length} value(s) differ from ${path.basename(V2_RECORD_FILE)}:`);
        for (const d of drifts.slice(0, 50)) console.error(`  ${d.path}: expected ${JSON.stringify(d.expected)}, got ${JSON.stringify(d.actual)}`);
      } else {
        console.log(`v2 record check: every value in ${path.basename(V2_RECORD_FILE)} (commit 9617f1f) reproduces exactly.`);
      }
    }

    const lat = ctx.latencies;
    console.log(
      `Telemetry batch round trip (HMAC verify + insert + full v3 risk recompute), in-process: p50 ${round(quantile(lat, 0.5), 1)} ms, ` +
        `p95 ${round(quantile(lat, 0.95), 1)} ms over ${lat.length} batches; wall clock ${round((Date.now() - wall0) / 1000, 1)} s.`
    );
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
  }
  if (failures) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
