// ============================================
// SIEGE — Risk score evaluation on scripted sessions
// ============================================
// Drives the real HTTP API in-process (Express app +
// in-memory MongoDB): each simulated candidate starts the
// exam, uploads its scripted telemetry in HMAC-signed
// batches, and the reviewer endpoint returns the server's
// risk score. Reports how well the score separates honest
// from suspicious scripts.
//
//   npm run eval:risk -w server   (writes docs/results/risk_eval.{json,md})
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
import { RISK_BANDS } from '../../../ai/risk-engine/index.js';
import { generateSession, makeRng, HONEST_PROFILES, SUSPICIOUS_PROFILES, type ProfileName } from './scenarios.js';

const PER_PROFILE = Number(process.env.EVAL_PER_PROFILE || 30);
const SEED = Number(process.env.EVAL_SEED || 7);

interface Row { profile: ProfileName; honest: boolean; risk: number; v1: number; level: string; events: number }

// The original (v1) server weights from the hackathon build, for comparison:
// score = min(100, sum over types of min(count * perEvent, cap)).
const V1_WEIGHTS: Record<string, { perEvent: number; cap: number }> = {
  TAB_SWITCH: { perEvent: 15, cap: 45 }, COPY_PASTE: { perEvent: 20, cap: 60 },
  FACE_MISSING: { perEvent: 30, cap: 60 }, MULTIPLE_FACES: { perEvent: 50, cap: 100 },
  KEYSTROKE_ANOMALY: { perEvent: 10, cap: 30 }, LIVENESS_FAIL: { perEvent: 40, cap: 40 },
  FULLSCREEN_EXIT: { perEvent: 15, cap: 45 }, API_MANIPULATION: { perEvent: 100, cap: 100 },
  PHONE_DETECTED: { perEvent: 80, cap: 100 }, HEAD_AWAY: { perEvent: 30, cap: 60 },
};
function v1Score(events: Array<{ eventType: string }>): number {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.eventType, (counts.get(e.eventType) ?? 0) + 1);
  let total = 0;
  for (const [t, c] of counts) if (V1_WEIGHTS[t]) total += Math.min(c * V1_WEIGHTS[t].perEvent, V1_WEIGHTS[t].cap);
  return Math.min(100, total);
}

function auc(pos: number[], neg: number[]): number {
  // Probability a random suspicious session scores above a random honest one (ties = 0.5)
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

async function main() {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const t0 = Date.now();

  const recruiter = await User.create({ email: 'eval-rec@siege.dev', password: 'unused-pass', name: 'Eval', role: 'recruiter' });
  const recToken = generateToken({ userId: recruiter._id.toString(), email: recruiter.email, role: 'recruiter' });
  const exam = await Exam.create({
    title: 'Eval exam', description: 'risk eval', duration: 45, createdBy: recruiter._id, isPublished: true,
    questions: [{ type: 'mcq', title: 'q', description: 'q', points: 1, options: ['a', 'b'], correctOption: 0 }],
  });

  const profiles = [...HONEST_PROFILES, ...SUSPICIOUS_PROFILES];
  const rng = makeRng(SEED);
  const rows: Row[] = [];
  const batchLatencies: number[] = [];
  let n = 0;

  for (const profile of profiles) {
    for (let i = 0; i < PER_PROFILE; i++) {
      n++;
      const [cand] = await User.insertMany([{ email: `c${n}@eval.dev`, password: 'x'.repeat(60), name: `c${n}`, role: 'candidate' }]);
      const token = generateToken({ userId: cand._id.toString(), email: cand.email, role: 'candidate' });

      const start = await request(app).post(`/api/exams/${exam._id}/start`).set('Authorization', `Bearer ${token}`);
      if (start.status !== 201) throw new Error(`start failed: ${start.status} ${JSON.stringify(start.body)}`);
      const { sessionId, hmacSecret } = start.body.data;

      const events = generateSession(profile, rng, Date.now(), 45);
      // the client flushes every 10 s; batch in chunks of 5 events
      for (let b = 0; b < events.length; b += 5) {
        const body = JSON.stringify({ sessionId, events: events.slice(b, b + 5) });
        const sig = crypto.createHmac('sha256', hmacSecret).update(body).digest('hex');
        const t = process.hrtime.bigint();
        const res = await request(app).post('/api/telemetry').set('Authorization', `Bearer ${token}`)
          .set('Content-Type', 'application/json').set('X-HMAC-Signature', sig).send(body);
        batchLatencies.push(Number(process.hrtime.bigint() - t) / 1e6);
        if (res.status !== 200) throw new Error(`telemetry failed: ${res.status} ${JSON.stringify(res.body)}`);
      }

      const risk = await request(app).get(`/api/sessions/${sessionId}/risk`).set('Authorization', `Bearer ${recToken}`);
      rows.push({
        profile,
        honest: HONEST_PROFILES.includes(profile),
        risk: risk.body.data.totalRisk,
        v1: v1Score(events),
        level: risk.body.data.level,
        events: events.length,
      });
    }
  }

  const honest = rows.filter((r) => r.honest).map((r) => r.risk);
  const suspicious = rows.filter((r) => !r.honest).map((r) => r.risk);
  const atThreshold = (t: number) => ({
    threshold: t,
    honestFlagged: honest.filter((r) => r >= t).length,
    honestTotal: honest.length,
    suspiciousFlagged: suspicious.filter((r) => r >= t).length,
    suspiciousTotal: suspicious.length,
  });

  const v1Honest = rows.filter((r) => r.honest).map((r) => r.v1);
  const v1Suspicious = rows.filter((r) => !r.honest).map((r) => r.v1);
  const v1 = {
    auc: +auc(v1Suspicious, v1Honest).toFixed(3),
    honestMean: +mean(v1Honest).toFixed(1),
    honestAtOrAbove60: v1Honest.filter((r) => r >= 60).length,
    honestAt100: v1Honest.filter((r) => r >= 100).length,
    suspiciousAt100: v1Suspicious.filter((r) => r >= 100).length,
  };

  const perProfile = profiles.map((p) => {
    const rs = rows.filter((r) => r.profile === p).map((r) => r.risk);
    return {
      profile: p,
      group: HONEST_PROFILES.includes(p) ? 'honest' : 'suspicious',
      n: rs.length,
      mean: +mean(rs).toFixed(1),
      min: Math.min(...rs),
      median: pct(rs, 0.5),
      max: Math.max(...rs),
      flaggedAt40: rs.filter((r) => r >= RISK_BANDS.FLAG).length,
      v1Mean: +mean(rows.filter((r) => r.profile === p).map((r) => r.v1)).toFixed(1),
    };
  });

  const result = {
    generatedAt: new Date().toISOString(),
    method:
      'Scripted sessions (server/src/sim/scenarios.ts, seeded PRNG) sent through the real API: ' +
      'POST /api/exams/:id/start, HMAC-signed POST /api/telemetry batches of 5, GET /api/sessions/:id/risk. ' +
      'In-memory MongoDB, single process.',
    seed: SEED,
    sessions: rows.length,
    perProfile,
    auc: +auc(suspicious, honest).toFixed(3),
    v1Baseline: v1,
    thresholds: [20, 30, 40, 50, 60, 80].map(atThreshold),
    honestMax: Math.max(...honest),
    suspiciousMin: Math.min(...suspicious),
    telemetryBatchLatencyMs: {
      batches: batchLatencies.length,
      p50: +pct(batchLatencies, 0.5).toFixed(1),
      p95: +pct(batchLatencies, 0.95).toFixed(1),
    },
    wallClockSeconds: +((Date.now() - t0) / 1000).toFixed(1),
  };

  const outDir = path.resolve(__dirname, '../../../docs/results');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'risk_eval.json'), JSON.stringify(result, null, 2) + '\n');

  const md = [
    '# Risk score on scripted honest vs. suspicious sessions',
    '',
    `Generated by \`npm run eval:risk -w server\` (seed ${SEED}, ${PER_PROFILE} sessions per profile, ${rows.length} total).`,
    '',
    result.method,
    '',
    'These are behaviour scripts, not recordings of real candidates; the numbers show how the scoring model',
    'behaves on the noise and cheating patterns the scripts encode, not real-world accuracy.',
    '',
    `| Profile | Group | n | Mean | Min | Median | Max | Flagged for review (>= ${RISK_BANDS.FLAG}) | v1 mean |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...perProfile.map((p) => `| ${p.profile} | ${p.group} | ${p.n} | ${p.mean} | ${p.min} | ${p.median} | ${p.max} | ${p.flaggedAt40}/${p.n} | ${p.v1Mean} |`),
    '',
    `ROC AUC (suspicious vs honest): **${result.auc}** (v2). The original v1 additive weights on the same events: AUC ${v1.auc}, honest mean ${v1.honestMean}, ${v1.honestAtOrAbove60}/${honest.length} honest sessions at >= 60 and ${v1.honestAt100}/${honest.length} at 100.`,
    '',
    '| Threshold | Honest flagged | Suspicious flagged |',
    '|---|---|---|',
    ...result.thresholds.map((t) => `| ${t.threshold} | ${t.honestFlagged}/${t.honestTotal} | ${t.suspiciousFlagged}/${t.suspiciousTotal} |`),
    '',
    `Telemetry batch round trip (HMAC verify + insert + full risk recompute), in-process: p50 ${result.telemetryBatchLatencyMs.p50} ms, p95 ${result.telemetryBatchLatencyMs.p95} ms over ${result.telemetryBatchLatencyMs.batches} batches.`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'risk_eval.md'), md);
  console.log(md);

  await mongoose.disconnect();
  await mongo.stop();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
