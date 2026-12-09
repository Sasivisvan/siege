// ============================================
// SIEGE — Frozen risk models for held-out evaluation
// ============================================
// v2: the weights (ai/risk-engine/weights.ts), the scorer
// (ai/risk-engine/scorer.ts) and the review threshold
// (RISK_BANDS.FLAG = 40) were tuned on the scripted sessions
// in scenarios.ts (seed 7). Before any held-out session
// script existed, they were frozen here (commit e3ab800): the
// SHA-256 of both files is recorded below, and
// server/tests/frozenModel.test.ts fails if either file
// changes. The held-out v1 numbers are only meaningful for
// this exact model.
//
// v3: tuned on the tuning set and held-out set v1 (both seen
// data for it), then frozen here before any blind held-out set
// was written. Frozen are the scoring files and threshold, the
// client derivation code that turns raw behaviour into the
// events v3 scores, and the raw-behaviour simulator a held-out
// writer scripts sessions with. The same test fails if any of
// them changes.
//
// To change the scoring, do NOT edit the hashes to match.
// Write the change as a new model version, keep these results
// as they are, and test the new version on a fresh held-out
// set written after that change (see README.md, Results).
//
// The hackathon (v1) additive weights are kept here too, as
// the frozen baseline the held-out sets compare against.
// ============================================

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const FROZEN_MODEL = {
  frozenOn: '2026-12-10',
  /** Review threshold: a session at or above it goes to human review. */
  threshold: 40,
  /** SHA-256 of the file contents (LF line endings). */
  files: {
    'ai/risk-engine/weights.ts': 'b44b7d124582a997670c5df2a7b24875d93d4fb46b3ab04ed210c4c14dcfd9c1',
    'ai/risk-engine/scorer.ts': '44760849f019e1dab1618eae2135661f51ea02d29853b58660e6302e3211d5bf',
  } as Record<string, string>,
} as const;

export const FROZEN_MODEL_V3 = {
  frozenOn: '2026-12-10',
  /** Review threshold: a session at or above it goes to human review. */
  threshold: 40,
  /** SHA-256 of the file contents (LF line endings). */
  files: {
    // scoring: signal table, parameters, bands; scorer
    'ai/risk-engine/signalsV3.ts': 'f1b9d592ef7c6fe10ceefbba22b545b22e380b45913d122451e6d0acd407dc95',
    'ai/risk-engine/scorerV3.ts': '0f1a8e8abf1ecd9b5dd4c0e8e7b324c5904764b4ce0fd6a8dfc6cbe666b1ed90',
    // client derivation: raw camera / browser / keyboard input -> telemetry events
    'ai/client-vision/episodes.ts': 'c6330bd88706e18a95b1c2070e13427a5366cc77598ba49dade0401b061e0f05',
    'ai/client-vision/headPose.ts': '4b19879f312e32f202cf5d663b9740de6a2c0fdc694b0314b37f114f0e2a42c1',
    'ai/client-vision/lighting.ts': 'd01567834f1049ac0b90eaaf9ad5210bc073f6265f541e243415e55f5bf06ab9',
    'ai/client-signals/browser.ts': '2c69a547981569bd015360e5a1f1a9cf47dc7e33093e0e4581b7cde24dbe0524',
    'ai/client-signals/keystrokes.ts': '5bc9eb1a89f095f5d58dae0a4ca98c03f33adff22a41a9955caf6cc97b0644d3',
    // raw-behaviour simulator used to script held-out sets
    'server/src/sim/behaviour/script.ts': 'ac31b4c3953c61a072ef34b878cdf447ce257d5e07b6caddaf1d68ed9413af8a',
    'server/src/sim/behaviour/render.ts': 'e77ac3b277fe7c3980dc6778a1c2691f44f623173163c0b4ec94b5a3e3257a7c',
    'server/src/sim/behaviour/sets.ts': 'd19dee4f38117a0ae007d9f198a7a73150420bcee05becdbca0a5e5b893d3dff',
    'server/src/sim/behaviour/legacy.ts': '82b969bfd53dff00d3555c9f99241ffd6480ac19a959a71944085bf517f939df',
  } as Record<string, string>,
} as const;

const REPO_ROOT = path.resolve(__dirname, '../../..');

/** SHA-256 of a repo file, with CRLF normalised to LF so checkouts on any OS agree. */
export function fileSha256(relPath: string): string {
  const text = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const changed = (files: Record<string, string>) =>
  Object.entries(files)
    .filter(([file, sha]) => fileSha256(file) !== sha)
    .map(([file]) => file);

/** v2 files whose current contents differ from the frozen hashes (empty = model unchanged). */
export function changedModelFiles(): string[] {
  return changed(FROZEN_MODEL.files);
}

/** v3 files (scoring, client derivation, simulator) that differ from the frozen hashes. */
export function changedModelFilesV3(): string[] {
  return changed(FROZEN_MODEL_V3.files);
}

// The original (v1) server weights from the hackathon build (server/src/types/index.ts
// at commit 9bdf9fb): score = min(100, sum over types of min(count * perEvent, cap)).
// Event types not listed here scored 0 in v1. v1 auto-flagged sessions at >= 90.
export const V1_WEIGHTS: Record<string, { perEvent: number; cap: number }> = {
  TAB_SWITCH: { perEvent: 15, cap: 45 }, COPY_PASTE: { perEvent: 20, cap: 60 },
  FACE_MISSING: { perEvent: 30, cap: 60 }, MULTIPLE_FACES: { perEvent: 50, cap: 100 },
  KEYSTROKE_ANOMALY: { perEvent: 10, cap: 30 }, LIVENESS_FAIL: { perEvent: 40, cap: 40 },
  FULLSCREEN_EXIT: { perEvent: 15, cap: 45 }, API_MANIPULATION: { perEvent: 100, cap: 100 },
  PHONE_DETECTED: { perEvent: 80, cap: 100 }, HEAD_AWAY: { perEvent: 30, cap: 60 },
};
export const V1_AUTO_FLAG = 90;

export function v1Score(events: Array<{ eventType: string }>): number {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.eventType, (counts.get(e.eventType) ?? 0) + 1);
  let total = 0;
  for (const [t, c] of counts) if (V1_WEIGHTS[t]) total += Math.min(c * V1_WEIGHTS[t].perEvent, V1_WEIGHTS[t].cap);
  return Math.min(100, total);
}
