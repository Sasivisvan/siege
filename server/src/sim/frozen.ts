// ============================================
// SIEGE — Frozen risk model for held-out evaluation
// ============================================
// The v2 weights (ai/risk-engine/weights.ts), the scorer
// (ai/risk-engine/scorer.ts) and the review threshold
// (RISK_BANDS.FLAG = 40) were tuned on the scripted sessions
// in scenarios.ts (seed 7). Before any held-out session
// script existed, they were frozen here: the SHA-256 of both
// files is recorded below, and server/tests/frozenModel.test.ts
// fails if either file changes. The held-out numbers are
// only meaningful for this exact model.
//
// To change the scoring, do NOT edit the hashes to match.
// Write the change as a new model version, keep these results
// as they are, and test the new version on a fresh held-out
// set written after that change (see README.md, Results).
//
// The hackathon (v1) additive weights are kept here too, as
// the frozen baseline the held-out set compares against.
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

const REPO_ROOT = path.resolve(__dirname, '../../..');

/** SHA-256 of a repo file, with CRLF normalised to LF so checkouts on any OS agree. */
export function fileSha256(relPath: string): string {
  const text = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Files whose current contents differ from the frozen hashes (empty = model unchanged). */
export function changedModelFiles(): string[] {
  return Object.entries(FROZEN_MODEL.files)
    .filter(([file, sha]) => fileSha256(file) !== sha)
    .map(([file]) => file);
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
