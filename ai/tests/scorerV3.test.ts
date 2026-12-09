import { describe, it, expect } from 'vitest';
import { scoreEventsV3, classifyEventV3, riskLevelV3 } from '../risk-engine/scorerV3';
import { RISK_SIGNALS_V3, RISK_BANDS_V3, KNOWN_EVENT_TYPES_V3 } from '../risk-engine/signalsV3';
import { ACCEPTED_EVENT_TYPES } from '../risk-engine/events';
import { explainRisk } from '../risk-engine/explainer';

const ev = (eventType: string, metadata: Record<string, unknown> = {}, timestamp = 1000) => ({ eventType, timestamp, metadata });
const sat = (id: string, evidence: number) => RISK_SIGNALS_V3[id].cap * (1 - Math.exp(-evidence / RISK_SIGNALS_V3[id].scale));

describe('risk scorer v3', () => {
  it('returns 0 / clean with no evidence-quality issue for an empty session', () => {
    const r = scoreEventsV3([]);
    expect(r).toMatchObject({ totalRisk: 0, level: 'clean', flagged: false, breakdown: [] });
    expect(r.evidenceQuality.degraded).toBe(false);
  });

  it('weighs a page-hidden tab switch above a focus-only blur', () => {
    const hidden = scoreEventsV3([ev('TAB_SWITCH', { type: 'visibility' })]);
    const blur = scoreEventsV3([ev('TAB_SWITCH', { type: 'blur' })]);
    expect(hidden.breakdown[0].signal).toBe('TAB_HIDDEN');
    expect(blur.breakdown[0].signal).toBe('FOCUS_LOST');
    expect(hidden.totalRisk).toBeGreaterThan(blur.totalRisk);
    expect(blur.totalRisk).toBeCloseTo(sat('FOCUS_LOST', 1), 0);
  });

  it('weighs long pastes from outside the exam above short ones, copies and exam-text pastes', () => {
    const long = scoreEventsV3([ev('COPY_PASTE', { action: 'paste', textLength: 600, fromExam: false })]).totalRisk;
    const short = scoreEventsV3([ev('COPY_PASTE', { action: 'paste', textLength: 20, fromExam: false })]).totalRisk;
    const own = scoreEventsV3([ev('COPY_PASTE', { action: 'paste', textLength: 600, fromExam: true })]);
    const copy = scoreEventsV3([ev('COPY_PASTE', { action: 'copy', textLength: 600 })]);
    expect(long).toBeGreaterThan(short);
    expect(own.breakdown[0].signal).toBe('CLIPBOARD_MINOR');
    expect(copy.breakdown[0].signal).toBe('CLIPBOARD_MINOR');
    expect(long).toBeGreaterThan(own.totalRisk);
    expect(classifyEventV3(ev('COPY_PASTE', { action: 'paste' }))).toEqual({ signal: 'PASTE_EXTERNAL', units: 1, degraded: false });
  });

  it('counts glances per glance and direction: repeated downward glances outweigh long upward ones', () => {
    const down = scoreEventsV3(Array.from({ length: 6 }, (_, i) => ev('HEAD_AWAY', { durationMs: 4000, direction: 'down' }, i))).totalRisk;
    const up = scoreEventsV3(Array.from({ length: 6 }, (_, i) => ev('HEAD_AWAY', { durationMs: 25_000, direction: 'up' }, i))).totalRisk;
    const side = scoreEventsV3(Array.from({ length: 6 }, (_, i) => ev('HEAD_AWAY', { durationMs: 4000, direction: 'side' }, i))).totalRisk;
    expect(down).toBeGreaterThan(side);
    expect(side).toBeGreaterThan(up);
    const longer = scoreEventsV3([ev('HEAD_AWAY', { durationMs: 60_000, direction: 'up' })]).totalRisk;
    const shorter = scoreEventsV3([ev('HEAD_AWAY', { durationMs: 5_000, direction: 'up' })]).totalRisk;
    expect(longer).toBe(shorter);
  });

  it('does not score camera evidence recorded in low light, and flags the evidence as degraded', () => {
    const r = scoreEventsV3([
      ev('ENV_CHECK', { meanLuma: 30, lowLight: true, frames: 5 }),
      ev('LOW_LIGHT', { durationMs: 600_000, meanLuma: 30 }),
      ev('FACE_MISSING', { durationMs: 20_000, lowLight: true }),
      ev('PHONE_DETECTED', { confidence: 0.55, lowLight: true }),
      ev('HEAD_AWAY', { durationMs: 5000, direction: 'down', lowLight: true }),
      ev('TAB_SWITCH', { type: 'blur' }),
    ]);
    expect(r.totalRisk).toBeCloseTo(sat('FOCUS_LOST', 1), 0);
    expect(r.evidenceQuality.degraded).toBe(true);
    expect(r.evidenceQuality.unscoredEvents).toBe(3);
    expect(r.evidenceQuality.lowLightSec).toBe(600);
    const unscored = r.breakdown.filter((b) => !b.scored);
    expect(unscored.map((b) => b.signal).sort()).toEqual(['FACE_MISSING_LOW_LIGHT', 'HEAD_DOWN_LOW_LIGHT', 'PHONE_DETECTED_LOW_LIGHT']);
    for (const b of unscored) expect(b.attributedRisk).toBe(0);
    const lit = scoreEventsV3([ev('FACE_MISSING', { durationMs: 20_000, lowLight: false })]);
    expect(lit.totalRisk).toBeGreaterThan(0);
    expect(lit.evidenceQuality.degraded).toBe(false);
  });

  it('attributed points sum to the total (explainable)', () => {
    const r = scoreEventsV3([
      ev('TAB_SWITCH', { type: 'visibility' }), ev('TAB_SWITCH', { type: 'blur' }),
      ev('COPY_PASTE', { action: 'paste', textLength: 300 }), ev('HEAD_AWAY', { durationMs: 6000, direction: 'down' }),
      ev('PHONE_DETECTED', { confidence: 0.81 }), ev('MULTIPLE_FACES', { durationMs: 4000 }),
    ]);
    const sum = r.breakdown.reduce((s, b) => s + b.attributedRisk, 0);
    expect(Math.abs(sum - r.totalRisk)).toBeLessThanOrEqual(0.3);
    for (let i = 1; i < r.breakdown.length; i++) expect(r.breakdown[i - 1].attributedRisk).toBeGreaterThanOrEqual(r.breakdown[i].attributedRisk);
    expect(new Set(r.breakdown.map((b) => b.signal)).size).toBe(r.breakdown.length);
  });

  it('combines as a noisy-OR and hard violations force 100', () => {
    const a = scoreEventsV3([ev('PHONE_DETECTED')]).totalRisk;
    const b = scoreEventsV3([ev('MULTIPLE_FACES', { durationMs: 20_000 })]).totalRisk;
    const both = scoreEventsV3([ev('PHONE_DETECTED'), ev('MULTIPLE_FACES', { durationMs: 20_000 })]).totalRisk;
    expect(both).toBeCloseTo(100 * (1 - (1 - a / 100) * (1 - b / 100)), 0);
    const hard = scoreEventsV3([ev('TAB_SWITCH'), ev('API_MANIPULATION')]);
    expect(hard.totalRisk).toBe(100);
    expect(hard.breakdown[0]).toMatchObject({ signal: 'API_MANIPULATION', attributedRisk: 100 });
  });

  it('is order independent and ignores informational and unknown events', () => {
    const events = [ev('TAB_SWITCH', { type: 'visibility' }), ev('COPY_PASTE', { action: 'paste', textLength: 50 }), ev('FACE_MISSING', { durationMs: 9000 })];
    expect(scoreEventsV3(events).totalRisk).toBe(scoreEventsV3([...events].reverse()).totalRisk);
    const r = scoreEventsV3([ev('HEARTBEAT'), ev('FOCUS_RETURNED', { awayMs: 3000 }), ev('NOT_A_SIGNAL')]);
    expect(r.totalRisk).toBe(0);
    expect(r.ignoredEvents).toBe(1);
  });

  it('flags at its band and the server accepts every type it scores', () => {
    expect(riskLevelV3(RISK_BANDS_V3.FLAG)).toBe('medium');
    for (const t of KNOWN_EVENT_TYPES_V3) expect(ACCEPTED_EVENT_TYPES).toContain(t);
  });

  it('explains degraded evidence and leaves unscored rows out of the main factors', () => {
    const r = scoreEventsV3([ev('LOW_LIGHT', { durationMs: 120_000 }), ev('FACE_MISSING', { durationMs: 20_000, lowLight: true }), ev('TAB_SWITCH', { type: 'visibility' })]);
    const text = explainRisk(r.totalRisk, r.breakdown, r.evidenceQuality.reasons);
    expect(text).toContain('Main factors: Switched to another tab');
    expect(text).toContain('Evidence quality: degraded');
    expect(text).toContain('not scored');
  });
});
