import { describe, it, expect } from 'vitest';
import { explainRisk } from '../risk-engine/explainer';
import { scoreEvents } from '../risk-engine/scorer';

describe('risk explainer', () => {
  it('explains a clean session', () => {
    expect(explainRisk(0, [])).toBe('0% risk (Clean). No suspicious events were recorded.');
  });

  it('names the top factors with their attributed points and evidence', () => {
    const r = scoreEvents([
      { eventType: 'PHONE_DETECTED', timestamp: 1, metadata: { confidence: 0.9 } },
      { eventType: 'TAB_SWITCH', timestamp: 2 },
      { eventType: 'TAB_SWITCH', timestamp: 3 },
    ]);
    const text = explainRisk(r.totalRisk, r.breakdown);
    expect(text).toMatch(/^\d+(\.\d)?% risk \((Low|Medium|High|Critical)\)\./);
    expect(text).toContain('Phone in view +');
    expect(text).toContain('Left the exam tab +');
    expect(text).toContain('switched away from the exam 2 times');
    expect(text).toContain('peak detector confidence 90%');
  });
});
