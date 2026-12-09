// ============================================
// SIEGE — Explainable Risk Scorer (v2)
// ============================================
// Deterministic, dependency-free. Turns raw telemetry
// events into a 0-100 risk score plus a per-signal
// breakdown that a reviewer can audit.
//
//   1. Group events by type and sum their evidence
//      (count, or episode seconds for duration signals).
//   2. Each signal saturates:  c = cap * (1 - e^(-evidence/scale))
//   3. Signals combine as a noisy-OR:
//        total = 100 * (1 - prod(1 - c_i / 100))
//      Independent weak signals add up, but the total can
//      never exceed 100 and one noisy detector cannot
//      dominate on its own.
//   4. Hard violations (tampered telemetry, forged SEB keys)
//      force the total to 100.
// ============================================

import { RISK_SIGNALS, RISK_BANDS, INFORMATIONAL_EVENTS } from './weights';

export interface RiskEventInput {
  eventType: string;
  timestamp: number;
  metadata?: Record<string, unknown> | null;
}

/** v1 input shape: pre-aggregated counts. */
export interface EventCount {
  eventType: string;
  count: number;
}

export interface RiskBreakdown {
  eventType: string;
  label: string;
  category: string;
  count: number;
  /** Seconds of evidence for duration signals, otherwise null. */
  durationSec: number | null;
  /** This signal's own score, 0-cap. */
  contributedRisk: number;
  maxRisk: number;
  /** Share of the final score attributed to this signal (sums to totalRisk). */
  attributedRisk: number;
  firstAt: number | null;
  lastAt: number | null;
  /** Highest detector confidence seen, if events carried one. */
  maxConfidence: number | null;
  hard: boolean;
  evidence: string;
}

export type RiskLevel = 'clean' | 'low' | 'medium' | 'high' | 'critical';

export interface RiskResult {
  totalRisk: number;
  level: RiskLevel;
  flagged: boolean;
  breakdown: RiskBreakdown[];
  ignoredEvents: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function riskLevel(total: number): RiskLevel {
  if (total >= RISK_BANDS.CRITICAL) return 'critical';
  if (total >= RISK_BANDS.HIGH) return 'high';
  if (total >= RISK_BANDS.MEDIUM) return 'medium';
  if (total >= RISK_BANDS.LOW) return 'low';
  return 'clean';
}

function eventSeconds(e: RiskEventInput, fallback: number): number {
  const ms = Number(e.metadata?.durationMs);
  if (Number.isFinite(ms) && ms > 0) return Math.min(ms / 1000, 3600);
  return fallback;
}

function describe(type: string, count: number, seconds: number | null, maxConf: number | null): string {
  const s = RISK_SIGNALS[type];
  const times = `${count} time${count === 1 ? '' : 's'}`;
  let text = `Candidate ${s.phrase} ${times}`;
  if (seconds !== null) text += ` (${Math.round(seconds)}s in total)`;
  if (maxConf !== null) text += `, peak detector confidence ${Math.round(maxConf * 100)}%`;
  return text + '.';
}

/**
 * Score a list of raw telemetry events.
 */
export function scoreEvents(events: RiskEventInput[]): RiskResult {
  const groups = new Map<string, RiskEventInput[]>();
  let ignored = 0;

  for (const e of events) {
    if (!RISK_SIGNALS[e.eventType]) {
      if (!INFORMATIONAL_EVENTS.has(e.eventType)) ignored++;
      continue;
    }
    const list = groups.get(e.eventType) ?? [];
    list.push(e);
    groups.set(e.eventType, list);
  }

  const breakdown: RiskBreakdown[] = [];
  let survival = 1; // prod(1 - c_i/100)
  let hardHit = false;

  for (const [type, list] of groups) {
    const s = RISK_SIGNALS[type];
    const count = list.length;
    const seconds =
      s.kind === 'duration'
        ? list.reduce((sum, e) => sum + eventSeconds(e, s.defaultSeconds ?? 1), 0)
        : null;
    const evidence = s.kind === 'duration' ? (seconds as number) : count;
    const contribution = s.hard ? 100 : s.cap * (1 - Math.exp(-evidence / s.scale));

    const confs = list
      .map((e) => Number(e.metadata?.confidence))
      .filter((c) => Number.isFinite(c));
    const maxConfidence = confs.length ? Math.max(...confs) : null;
    const times = list.map((e) => e.timestamp).filter(Number.isFinite);

    if (s.hard) hardHit = true;
    survival *= 1 - contribution / 100;

    breakdown.push({
      eventType: type,
      label: s.label,
      category: s.category,
      count,
      durationSec: seconds === null ? null : round1(seconds),
      contributedRisk: round1(contribution),
      maxRisk: s.cap,
      attributedRisk: 0,
      firstAt: times.length ? Math.min(...times) : null,
      lastAt: times.length ? Math.max(...times) : null,
      maxConfidence: maxConfidence === null ? null : round1(maxConfidence * 100) / 100,
      hard: !!s.hard,
      evidence: describe(type, count, seconds, maxConfidence),
    });
  }

  const total = hardHit ? 100 : round1(100 * (1 - survival));

  // Attribute the final score to signals in proportion to -ln(1 - c_i),
  // which is exactly additive under the noisy-OR. Shares sum to the total.
  const logs = breakdown.map((b) =>
    b.hard ? Infinity : -Math.log(Math.max(1e-9, 1 - b.contributedRisk / 100))
  );
  const hardCount = breakdown.filter((b) => b.hard).length;
  const logSum = logs.reduce((a, b) => (Number.isFinite(b) ? a + b : a), 0);
  breakdown.forEach((b, i) => {
    if (hardHit) b.attributedRisk = b.hard ? round1(100 / hardCount) : 0;
    else b.attributedRisk = logSum > 0 ? round1((total * logs[i]) / logSum) : 0;
  });

  breakdown.sort((a, b) => b.attributedRisk - a.attributedRisk || b.contributedRisk - a.contributedRisk);

  return {
    totalRisk: total,
    level: riskLevel(total),
    flagged: total >= RISK_BANDS.FLAG,
    breakdown,
    ignoredEvents: ignored,
  };
}

/**
 * v1-compatible entry point: score pre-aggregated counts.
 * Duration signals use their default seconds per event.
 */
export function calculateRisk(counts: EventCount[]): RiskResult {
  const events: RiskEventInput[] = [];
  for (const { eventType, count } of counts) {
    for (let i = 0; i < count; i++) events.push({ eventType, timestamp: i });
  }
  return scoreEvents(events);
}
