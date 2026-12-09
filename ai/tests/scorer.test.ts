import { describe, it, expect } from 'vitest';
import { scoreEvents, calculateRisk, riskLevel } from '../risk-engine/scorer';
import { RISK_SIGNALS, RISK_BANDS, RISK_WEIGHTS } from '../risk-engine/weights';

const ev = (eventType: string, metadata: Record<string, unknown> = {}, timestamp = 1000) => ({
  eventType,
  timestamp,
  metadata,
});

describe('risk scorer v2', () => {
  it('returns 0 / clean for an empty session', () => {
    const r = scoreEvents([]);
    expect(r.totalRisk).toBe(0);
    expect(r.level).toBe('clean');
    expect(r.flagged).toBe(false);
    expect(r.breakdown).toHaveLength(0);
  });

  it('ignores informational events and counts unknown ones', () => {
    const r = scoreEvents([ev('HEARTBEAT'), ev('SEB_VERIFIED'), ev('NOT_A_SIGNAL')]);
    expect(r.totalRisk).toBe(0);
    expect(r.ignoredEvents).toBe(1);
  });

  it('saturates a count signal below its cap', () => {
    const one = scoreEvents([ev('TAB_SWITCH')]).totalRisk;
    const many = scoreEvents(Array.from({ length: 50 }, () => ev('TAB_SWITCH'))).totalRisk;
    expect(one).toBeGreaterThan(0);
    expect(many).toBeGreaterThan(one);
    expect(many).toBeLessThanOrEqual(RISK_SIGNALS.TAB_SWITCH.cap);
  });

  it('first tab switch is worth cap * (1 - e^(-1/scale))', () => {
    const s = RISK_SIGNALS.TAB_SWITCH;
    const expected = Math.round(s.cap * (1 - Math.exp(-1 / s.scale)) * 10) / 10;
    expect(scoreEvents([ev('TAB_SWITCH')]).totalRisk).toBe(expected);
  });

  it('uses episode duration for duration signals', () => {
    const short = scoreEvents([ev('FACE_MISSING', { durationMs: 5_000 })]);
    const long = scoreEvents([ev('FACE_MISSING', { durationMs: 120_000 })]);
    expect(long.totalRisk).toBeGreaterThan(short.totalRisk);
    expect(long.breakdown[0].durationSec).toBe(120);
  });

  it('falls back to default seconds when an episode has no duration', () => {
    const r = scoreEvents([ev('FACE_MISSING')]);
    expect(r.breakdown[0].durationSec).toBe(RISK_SIGNALS.FACE_MISSING.defaultSeconds);
  });

  it('combines signals with a noisy-OR (never above 100, more than either alone)', () => {
    const a = scoreEvents([ev('PHONE_DETECTED')]).totalRisk;
    const b = scoreEvents([ev('MULTIPLE_FACES', { durationMs: 20_000 })]).totalRisk;
    const both = scoreEvents([ev('PHONE_DETECTED'), ev('MULTIPLE_FACES', { durationMs: 20_000 })]).totalRisk;
    expect(both).toBeGreaterThan(Math.max(a, b));
    expect(both).toBeLessThan(100);
    const expected = 100 * (1 - (1 - a / 100) * (1 - b / 100));
    expect(both).toBeCloseTo(expected, 0);
  });

  it('attributed shares sum to the total', () => {
    const r = scoreEvents([
      ev('TAB_SWITCH'), ev('TAB_SWITCH'), ev('COPY_PASTE'),
      ev('HEAD_AWAY', { durationMs: 30_000 }), ev('PHONE_DETECTED', { confidence: 0.81 }),
    ]);
    const sum = r.breakdown.reduce((s, b) => s + b.attributedRisk, 0);
    expect(sum).toBeCloseTo(r.totalRisk, 0);
    // sorted by attribution, largest first
    for (let i = 1; i < r.breakdown.length; i++) {
      expect(r.breakdown[i - 1].attributedRisk).toBeGreaterThanOrEqual(r.breakdown[i].attributedRisk);
    }
    const phone = r.breakdown.find((b) => b.eventType === 'PHONE_DETECTED')!;
    expect(phone.maxConfidence).toBe(0.81);
    expect(phone.evidence).toContain('81%');
  });

  it('hard violations force 100 and get all the attribution', () => {
    const r = scoreEvents([ev('TAB_SWITCH'), ev('API_MANIPULATION')]);
    expect(r.totalRisk).toBe(100);
    expect(r.level).toBe('critical');
    expect(r.flagged).toBe(true);
    expect(r.breakdown[0].eventType).toBe('API_MANIPULATION');
    expect(r.breakdown[0].attributedRisk).toBe(100);
  });

  it('flags at the FLAG band', () => {
    expect(riskLevel(RISK_BANDS.FLAG)).toBe('medium');
    expect(riskLevel(RISK_BANDS.HIGH)).toBe('high');
    expect(riskLevel(RISK_BANDS.CRITICAL)).toBe('critical');
    expect(riskLevel(RISK_BANDS.LOW - 0.1)).toBe('clean');
  });

  it('is order independent', () => {
    const events = [ev('TAB_SWITCH'), ev('COPY_PASTE'), ev('FACE_MISSING', { durationMs: 9000 })];
    expect(scoreEvents(events).totalRisk).toBe(scoreEvents([...events].reverse()).totalRisk);
  });

  it('keeps the v1 calculateRisk(counts) entry point', () => {
    const r = calculateRisk([{ eventType: 'TAB_SWITCH', count: 2 }, { eventType: 'PHONE_DETECTED', count: 1 }]);
    expect(r.breakdown).toHaveLength(2);
    expect(r.totalRisk).toBeGreaterThan(0);
    expect(RISK_WEIGHTS.PHONE_DETECTED.cap).toBe(RISK_SIGNALS.PHONE_DETECTED.cap);
  });
});
