import { RISK_BANDS, RISK_BANDS_V3, MODEL_V3 } from '../../ai/risk-engine/index.js';
import { FROZEN_MODEL, FROZEN_MODEL_V3, changedModelFiles, changedModelFilesV3, v1Score } from '../src/sim/frozen.js';

// The held-out evaluation (docs/results/heldout_eval.md) is only valid for the
// model frozen in server/src/sim/frozen.ts. If this fails, the scoring changed:
// do not update the hashes; see the header of frozen.ts.
describe('frozen risk model', () => {
  it('weights.ts and scorer.ts match the frozen hashes', () => {
    expect(changedModelFiles()).toEqual([]);
  });

  it('review threshold is the frozen one', () => {
    expect(RISK_BANDS.FLAG).toBe(FROZEN_MODEL.threshold);
  });

  it('v1 baseline is additive with per-type caps and a total cap of 100', () => {
    expect(v1Score([])).toBe(0);
    expect(v1Score(Array(5).fill({ eventType: 'TAB_SWITCH' }))).toBe(45);
    expect(v1Score([{ eventType: 'HEAD_AWAY' }, { eventType: 'TAB_SWITCH' }])).toBe(45);
    expect(v1Score([{ eventType: 'PHONE_DETECTED' }, { eventType: 'FACE_MISSING' }])).toBe(100);
    expect(v1Score([{ eventType: 'MULTI_SCREEN' }])).toBe(0);
  });
});

// Blind held-out sets written after the v3 freeze are only valid for the model,
// client derivation and simulator frozen in FROZEN_MODEL_V3. If this fails, do
// not update the hashes; see the header of frozen.ts.
describe('frozen risk model v3', () => {
  it('scoring, client derivation and simulator files match the frozen hashes', () => {
    expect(changedModelFilesV3()).toEqual([]);
  });

  it('freezes the scorer, its signal table and the derivation code', () => {
    for (const f of ['ai/risk-engine/signalsV3.ts', 'ai/risk-engine/scorerV3.ts', 'ai/client-vision/episodes.ts', 'ai/client-signals/browser.ts', 'server/src/sim/behaviour/render.ts']) {
      expect(Object.keys(FROZEN_MODEL_V3.files)).toContain(f);
    }
  });

  it('review threshold is the frozen one', () => {
    expect(RISK_BANDS_V3.FLAG).toBe(FROZEN_MODEL_V3.threshold);
    expect(MODEL_V3.flag).toBe(FROZEN_MODEL_V3.threshold);
  });
});
