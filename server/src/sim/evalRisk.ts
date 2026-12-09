// ============================================
// SIEGE — Risk score evaluation on scripted sessions
// ============================================
// Drives the real HTTP API in-process (Express app +
// in-memory MongoDB): each simulated candidate starts the
// exam, uploads its scripted telemetry in HMAC-signed
// batches, and the reviewer endpoint returns the server's
// risk score. Two sets are scored with the frozen model
// (server/src/sim/frozen.ts):
//
//   tuning set   scenarios.ts, seed 7, 9 profiles x 30.
//                The weights and the threshold were chosen
//                on it, so its numbers are optimistic.
//   held-out set heldout.ts, 15 variants x 30, written after
//                the freeze and never used for tuning.
//
//   npm run eval:risk           run both, write docs/results/*,
//                               fail if any number drifts from
//                               docs/results/expected/risk_eval_expected.json
//   npm run eval:risk:update    rewrite the expected file (review the diff)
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
import { scoreEvents } from '../../../ai/risk-engine/index.js';
import { generateSession, makeRng, HONEST_PROFILES, SUSPICIOUS_PROFILES, type SimEvent } from './scenarios.js';
import { HELDOUT_VARIANTS, HELDOUT_SEED, HELDOUT_PER_VARIANT, generateHeldoutSessions } from './heldout.js';
import { FROZEN_MODEL, V1_AUTO_FLAG, changedModelFiles, v1Score } from './frozen.js';
import { auc, bootstrapAuc, mean, quantile, round, wilson } from './metrics.js';
import { compareExpected, stringifyCompact } from './drift.js';
import { replayLegacy } from './behaviour/legacy.js';

const TUNING_SEED = 7;
const TUNING_PER_PROFILE = 30;
const BOOTSTRAP = { resamples: 2000, seed: 12345 };
const THRESHOLD = FROZEN_MODEL.threshold;

const RESULTS_DIR = path.resolve(__dirname, '../../../docs/results');
const EXPECTED_FILE = path.join(RESULTS_DIR, 'expected', 'risk_eval_expected.json');

interface ScriptedSession { group: string; honest: boolean; events: SimEvent[] }
interface Row { group: string; honest: boolean; v2: number; v1: number; attributed: Record<string, number> }

// ------------------------------------------------------------
// Run sessions through the API
// ------------------------------------------------------------

async function runThroughApi(sessions: ScriptedSession[], ctx: { examId: string; recToken: string; n: number; latencies: number[] }) {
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
    const events = s.events.map((e) => ({ ...e, timestamp: t0 + e.timestamp }));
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
    const v2: number = risk.body.data.totalRisk;
    // The API result must equal the shared scorer on the same events.
    const local = scoreEvents(events);
    if (v2 !== local.totalRisk) apiMismatches++;
    const attributed = Object.fromEntries(local.breakdown.map((b) => [b.eventType, b.attributedRisk]));
    rows.push({ group: s.group, honest: s.honest, v2, v1: v1Score(events), attributed });
  }
  return { rows, apiMismatches };
}

// ------------------------------------------------------------
// Summaries
// ------------------------------------------------------------

function summarise(rows: Row[], groups: Array<{ name: string; honest: boolean; description?: string }>) {
  const hon = rows.filter((r) => r.honest);
  const sus = rows.filter((r) => !r.honest);
  const boot = bootstrapAuc([sus.map((r) => r.v2), sus.map((r) => r.v1)], [hon.map((r) => r.v2), hon.map((r) => r.v1)], BOOTSTRAP);
  const ci = (c: { auc: number; lo: number; hi: number }) => ({ auc: round(c.auc, 3), ci95: [round(c.lo, 3), round(c.hi, 3)] });

  const flaggedAt = (key: 'v2' | 'v1', t: number) => {
    const h = hon.filter((r) => r[key] >= t).length;
    const s = sus.filter((r) => r[key] >= t).length;
    const wh = wilson(h, hon.length);
    const ws = wilson(s, sus.length);
    return {
      threshold: t,
      honestFlagged: h, honestTotal: hon.length, honestRateCi95: [round(wh.lo, 3), round(wh.hi, 3)],
      cheatingFlagged: s, cheatingTotal: sus.length, cheatingRateCi95: [round(ws.lo, 3), round(ws.hi, 3)],
    };
  };

  const perBehaviour = groups.map((g) => {
    const rs = rows.filter((r) => r.group === g.name);
    const v2 = rs.map((r) => r.v2);
    const v1 = rs.map((r) => r.v1);
    // Mean points of the v2 score attributed to each signal (additive attribution, see scorer.ts).
    const sums: Record<string, number> = {};
    for (const r of rs) for (const [t, x] of Object.entries(r.attributed)) sums[t] = (sums[t] ?? 0) + x;
    const topSignals = Object.entries(sums)
      .map(([t, x]) => ({ signal: t, meanPoints: round(x / rs.length, 1) }))
      .sort((a, b) => b.meanPoints - a.meanPoints || a.signal.localeCompare(b.signal))
      .slice(0, 3);
    return {
      behaviour: g.name,
      group: g.honest ? 'honest' : 'cheating',
      ...(g.description ? { description: g.description } : {}),
      n: rs.length,
      v2: {
        mean: round(mean(v2), 1), min: Math.min(...v2), median: quantile(v2, 0.5), max: Math.max(...v2),
        flagged: v2.filter((x) => x >= THRESHOLD).length,
      },
      v1: {
        mean: round(mean(v1), 1),
        flaggedAtFrozenThreshold: v1.filter((x) => x >= THRESHOLD).length,
        flaggedAtV1AutoFlag: v1.filter((x) => x >= V1_AUTO_FLAG).length,
      },
      topSignals,
    };
  });

  return {
    sessions: rows.length,
    honestSessions: hon.length,
    cheatingSessions: sus.length,
    v2: {
      ...ci(boot.perScorer[0]),
      atFrozenThreshold: flaggedAt('v2', THRESHOLD),
      thresholdSweep: [20, 30, 40, 50, 60, 80].map((t) => flaggedAt('v2', t)),
      honestMax: Math.max(...hon.map((r) => r.v2)),
      cheatingMin: Math.min(...sus.map((r) => r.v2)),
    },
    v1: {
      ...ci(boot.perScorer[1]),
      atFrozenThreshold: flaggedAt('v1', THRESHOLD),
      atV1AutoFlag: flaggedAt('v1', V1_AUTO_FLAG),
      honestMean: round(mean(hon.map((r) => r.v1)), 1),
      honestAtOrAbove60: hon.filter((r) => r.v1 >= 60).length,
      honestAt100: hon.filter((r) => r.v1 >= 100).length,
    },
    aucDifferenceV2MinusV1: ci(boot.diff01!),
    perBehaviour,
  };
}

type Summary = ReturnType<typeof summarise>;

const pctStr = (k: number, n: number) => `${k}/${n} (${round((100 * k) / n, 1)}%)`;
const ciStr = (c: number[]) => `${c[0]} to ${c[1]}`;
const rateCi = (c: number[]) => `${round(100 * c[0], 1)}-${round(100 * c[1], 1)}%`;

function headline(s: Summary): string[] {
  const a = s.v2.atFrozenThreshold;
  const b = s.v1.atFrozenThreshold;
  const c = s.v1.atV1AutoFlag;
  return [
    '| Scorer | ROC AUC [95% CI] | Honest flagged | Cheating flagged |',
    '|---|---|---|---|',
    `| v2 (frozen), score >= ${THRESHOLD} | **${s.v2.auc}** [${ciStr(s.v2.ci95)}] | ${pctStr(a.honestFlagged, a.honestTotal)} [${rateCi(a.honestRateCi95)}] | ${pctStr(a.cheatingFlagged, a.cheatingTotal)} [${rateCi(a.cheatingRateCi95)}] |`,
    `| v1 hackathon weights, score >= ${THRESHOLD} | ${s.v1.auc} [${ciStr(s.v1.ci95)}] | ${pctStr(b.honestFlagged, b.honestTotal)} | ${pctStr(b.cheatingFlagged, b.cheatingTotal)} |`,
    `| v1 at its own auto-flag (>= ${V1_AUTO_FLAG}) | same | ${pctStr(c.honestFlagged, c.honestTotal)} | ${pctStr(c.cheatingFlagged, c.cheatingTotal)} |`,
    '',
    `AUC difference v2 - v1: ${s.aucDifferenceV2MinusV1.auc} [${ciStr(s.aucDifferenceV2MinusV1.ci95)}] (paired bootstrap).`,
  ];
}

function behaviourTable(s: Summary, withDescription: boolean): string[] {
  return [
    `| Behaviour | Group | n | v2 mean | v2 min | v2 median | v2 max | v2 flagged (>= ${THRESHOLD}) | v1 mean | v1 flagged (>= ${THRESHOLD}) | Top v2 signals (mean points) |${withDescription ? ' What the script does |' : ''}`,
    `|---|---|---|---|---|---|---|---|---|---|---|${withDescription ? '---|' : ''}`,
    ...s.perBehaviour.map((p) =>
      `| ${p.behaviour} | ${p.group} | ${p.n} | ${p.v2.mean} | ${p.v2.min} | ${p.v2.median} | ${p.v2.max} | ${p.v2.flagged}/${p.n} | ${p.v1.mean} | ${p.v1.flaggedAtFrozenThreshold}/${p.n} | ${p.topSignals.map((t) => `${t.signal} ${t.meanPoints}`).join(', ')} |` +
      (withDescription ? ` ${(p as { description?: string }).description ?? ''} |` : '')
    ),
  ];
}

function sweepTable(s: Summary): string[] {
  return [
    '| v2 threshold | Honest flagged | Cheating flagged |',
    '|---|---|---|',
    ...s.v2.thresholdSweep.map((t) => `| ${t.threshold} | ${t.honestFlagged}/${t.honestTotal} | ${t.cheatingFlagged}/${t.cheatingTotal} |`),
  ];
}

// ------------------------------------------------------------
// Main
// ------------------------------------------------------------

async function main() {
  const update = process.argv.includes('--update');
  const changed = changedModelFiles();
  if (changed.length) {
    console.error(`The frozen risk model changed (${changed.join(', ')}). These results are only defined for the frozen model; see server/src/sim/frozen.ts.`);
    process.exit(1);
  }

  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const wall0 = Date.now();

  try {
    const recruiter = await User.create({ email: 'eval-rec@siege.dev', password: 'unused-pass', name: 'Eval', role: 'recruiter' });
    const recToken = generateToken({ userId: recruiter._id.toString(), email: recruiter.email, role: 'recruiter' });
    const exam = await Exam.create({
      title: 'Eval exam', description: 'risk eval', duration: 90, createdBy: recruiter._id, isPublished: true,
      questions: [{ type: 'mcq', title: 'q', description: 'q', points: 1, options: ['a', 'b'], correctOption: 0 }],
    });
    const ctx = { examId: exam._id.toString(), recToken, n: 0, latencies: [] as number[] };

    // Tuning set: the original generator, one PRNG stream, seed 7, 45-minute exams.
    const profiles = [...HONEST_PROFILES, ...SUSPICIOUS_PROFILES];
    const rng = makeRng(TUNING_SEED);
    const tuningSessions: ScriptedSession[] = [];
    for (const p of profiles) {
      for (let i = 0; i < TUNING_PER_PROFILE; i++) {
        // legacy events -> raw behaviour -> client derivation (replay mode, checked to reproduce them)
        const events = replayLegacy(generateSession(p, rng, 0, 45), 45, `tuning ${p} #${i}`);
        tuningSessions.push({ group: p, honest: HONEST_PROFILES.includes(p), events });
      }
    }
    const heldoutSessions: ScriptedSession[] = generateHeldoutSessions(0).map((s, i) => ({
      group: s.variant, honest: s.honest, events: replayLegacy(s.events, s.examMinutes, `heldout ${s.variant} #${i}`),
    }));

    const tuningRun = await runThroughApi(tuningSessions, ctx);
    const heldoutRun = await runThroughApi(heldoutSessions, ctx);
    const apiMismatches = tuningRun.apiMismatches + heldoutRun.apiMismatches;
    if (apiMismatches) throw new Error(`${apiMismatches} sessions: API score differs from scoreEvents() on the same events`);

    const tuning = summarise(tuningRun.rows, profiles.map((p) => ({ name: p, honest: HONEST_PROFILES.includes(p) })));
    const heldout = summarise(heldoutRun.rows, HELDOUT_VARIANTS.map((v) => ({ name: v.name, honest: v.honest, description: v.description })));

    const perSession = (rows: Row[]) => {
      const out: Record<string, { v2: number[]; v1: number[] }> = {};
      for (const r of rows) {
        out[r.group] ??= { v2: [], v1: [] };
        out[r.group].v2.push(r.v2);
        out[r.group].v1.push(r.v1);
      }
      return out;
    };

    const reproducible = {
      model: { frozenOn: FROZEN_MODEL.frozenOn, files: FROZEN_MODEL.files, threshold: THRESHOLD, v1AutoFlag: V1_AUTO_FLAG },
      bootstrap: BOOTSTRAP,
      tuning: { seed: TUNING_SEED, perProfile: TUNING_PER_PROFILE, ...tuning },
      heldout: { baseSeed: HELDOUT_SEED, perVariant: HELDOUT_PER_VARIANT, ...heldout },
      perSessionScores: { tuning: perSession(tuningRun.rows), heldout: perSession(heldoutRun.rows) },
    };

    const lat = ctx.latencies;
    const runtime = {
      generatedAt: new Date().toISOString(),
      telemetryBatchLatencyMs: { batches: lat.length, p50: round(quantile(lat, 0.5), 1), p95: round(quantile(lat, 0.95), 1) },
      wallClockSeconds: round((Date.now() - wall0) / 1000, 1),
    };

    const method =
      'Scripted sessions sent through the real API: POST /api/exams/:id/start, HMAC-signed POST /api/telemetry ' +
      'batches of 5, GET /api/sessions/:id/risk. In-memory MongoDB, single process. Every API score was checked ' +
      'against scoreEvents() on the same events (0 mismatches). AUC 95% CIs: stratified percentile bootstrap, ' +
      `${BOOTSTRAP.resamples} resamples, seed ${BOOTSTRAP.seed}; rate CIs: Wilson. v1 = hackathon additive weights on the same events.`;

    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(RESULTS_DIR, 'risk_eval.json'), JSON.stringify({ set: 'tuning', method, ...reproducible.tuning, runtime }, null, 2) + '\n');
    fs.writeFileSync(path.join(RESULTS_DIR, 'heldout_eval.json'), JSON.stringify({ set: 'heldout', method, ...reproducible.heldout, runtime }, null, 2) + '\n');

    const tuningMd = [
      '# Risk score on the TUNING set (scripted sessions)',
      '',
      `Generated by \`npm run eval:risk\` (seed ${TUNING_SEED}, ${TUNING_PER_PROFILE} sessions per profile, ${tuning.sessions} total, server/src/sim/scenarios.ts).`,
      '',
      `**These are tuning-set numbers.** The v2 weights and the review threshold (${THRESHOLD}) were chosen on these same sessions, so they are optimistic. ` +
        'For numbers on sessions the model never saw, see [heldout_eval.md](heldout_eval.md).',
      '',
      method,
      '',
      ...headline(tuning),
      '',
      ...behaviourTable(tuning, false),
      '',
      ...sweepTable(tuning),
      '',
      `Telemetry batch round trip (HMAC verify + insert + full risk recompute), in-process, over both sets: p50 ${runtime.telemetryBatchLatencyMs.p50} ms, p95 ${runtime.telemetryBatchLatencyMs.p95} ms over ${runtime.telemetryBatchLatencyMs.batches} batches.`,
      '',
    ].join('\n');

    const slipped = heldout.perBehaviour.filter((p) => p.group === 'cheating' && p.v2.flagged < p.n);
    const falseFlags = heldout.perBehaviour.filter((p) => p.group === 'honest' && p.v2.flagged > 0);
    const heldoutMd = [
      '# Risk score on the HELD-OUT set (scripted sessions)',
      '',
      `Generated by \`npm run eval:risk\` (${HELDOUT_VARIANTS.length} behaviour variants x ${HELDOUT_PER_VARIANT} sessions = ${heldout.sessions}; seeds ${HELDOUT_SEED} + 7919*i; server/src/sim/heldout.ts).`,
      '',
      'Protocol: the v2 weights, the scorer and the threshold were frozen in commit e3ab800 (server/src/sim/frozen.ts, SHA-256 of ' +
        'ai/risk-engine/weights.ts and scorer.ts, checked by a test and by this script). The held-out scripts were then written by ' +
        'Claude (an AI coding agent) on 2026-12-10, committed in dcce445 before any of them was scored, and have not been used to change the model. ' +
        'The author knew the frozen weights when writing them, so the set is held out from tuning but not blind to the model.',
      '',
      method,
      '',
      ...headline(heldout),
      '',
      '## Per behaviour',
      '',
      ...behaviourTable(heldout, true),
      '',
      `Cheating behaviours that slip under the threshold (${THRESHOLD}) at least once: ` +
        (slipped.length ? slipped.map((p) => `${p.behaviour} (${p.n - p.v2.flagged}/${p.n} missed)`).join(', ') : 'none') + '.',
      '',
      'Honest behaviours that get flagged at least once: ' +
        (falseFlags.length ? falseFlags.map((p) => `${p.behaviour} (${p.v2.flagged}/${p.n})`).join(', ') : 'none') + '.',
      '',
      ...sweepTable(heldout),
      '',
      'All sessions are scripted, not real candidates. The CIs cover resampling of these scripted sessions only, not the choice of which behaviours were scripted.',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(RESULTS_DIR, 'risk_eval.md'), tuningMd);
    fs.writeFileSync(path.join(RESULTS_DIR, 'heldout_eval.md'), heldoutMd);
    console.log(tuningMd);
    console.log(heldoutMd);

    // Drift check: every deterministic number against the committed expected file.
    if (update) {
      fs.mkdirSync(path.dirname(EXPECTED_FILE), { recursive: true });
      fs.writeFileSync(EXPECTED_FILE, stringifyCompact(reproducible));
      console.log(`Wrote ${path.relative(process.cwd(), EXPECTED_FILE)}`);
    } else {
      if (!fs.existsSync(EXPECTED_FILE)) throw new Error(`Missing ${EXPECTED_FILE}; run with --update once and commit it.`);
      const expected = JSON.parse(fs.readFileSync(EXPECTED_FILE, 'utf8'));
      const drifts = compareExpected(JSON.parse(JSON.stringify(reproducible)), expected);
      if (drifts.length) {
        console.error(`DRIFT: ${drifts.length} value(s) differ from ${path.basename(EXPECTED_FILE)}:`);
        for (const d of drifts.slice(0, 50)) console.error(`  ${d.path}: expected ${JSON.stringify(d.expected)}, got ${JSON.stringify(d.actual)}`);
        process.exitCode = 1;
      } else {
        console.log(`Drift check: all values match ${path.basename(EXPECTED_FILE)}.`);
      }
    }
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
