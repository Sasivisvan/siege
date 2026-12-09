// ============================================
// SIEGE — Explainable Risk Scorer, model v3
// ============================================
// Same structure as v2 (scorer.ts, frozen):
//
//   1. Each event is assigned to one signal (signalsV3.ts),
//      using the metadata the client derives (tab switch type,
//      paste length and origin, head direction, low light).
//   2. Each signal saturates:  c = cap * (1 - e^(-evidence/scale))
//      evidence = events (count), episode seconds (duration) or
//      a sum of per-event weights (units: a pasted text of n
//      characters from outside the exam weighs min(1, n / pasteFullChars)).
//   3. Noisy-OR:  total = 100 * (1 - prod(1 - c_i / 100)).
//   4. Hard violations force 100.
//   5. The total is split back into additive points per signal
//      in proportion to -ln(1 - c_i/100); the points sum to it.
//
// Camera evidence recorded in low light (face missing, head
// pose, a second face, a phone) is not scored: it is listed
// with 0 points and the result carries an evidence-quality
// flag for the reviewer.
// ============================================

import { RISK_SIGNALS_V3, PARAMS_V3, RISK_BANDS_V3, INFORMATIONAL_EVENTS_V3, type RiskSignalV3 } from './signalsV3';

export interface RiskEventInputV3 {
  eventType: string;
  timestamp: number;
  metadata?: Record<string, unknown> | null;
}

export interface ModelV3 {
  signals: Record<string, RiskSignalV3>;
  params: typeof PARAMS_V3;
  flag: number;
}

export const MODEL_V3: ModelV3 = { signals: RISK_SIGNALS_V3, params: PARAMS_V3, flag: RISK_BANDS_V3.FLAG };

export interface RiskBreakdownV3 {
  /** Signal id (unique per row), e.g. TAB_HIDDEN, HEAD_DOWN, FACE_MISSING_LOW_LIGHT. */
  signal: string;
  /** Telemetry event type the signal comes from. */
  eventType: string;
  label: string;
  category: string;
  count: number;
  durationSec: number | null;
  /** Evidence the signal saturates on (count, seconds or weighted units). */
  evidenceUnits: number;
  contributedRisk: number;
  maxRisk: number;
  attributedRisk: number;
  firstAt: number | null;
  lastAt: number | null;
  maxConfidence: number | null;
  hard: boolean;
  /** False for degraded evidence that is shown but not scored. */
  scored: boolean;
  evidence: string;
}

export interface EvidenceQuality {
  /** Camera evidence is unreliable for part of the session: review it, do not rely on the score alone. */
  degraded: boolean;
  reasons: string[];
  lowLightSec: number;
  unscoredEvents: number;
  environmentCheck: { meanLuma: number; lowLight: boolean } | null;
}

export type RiskLevelV3 = 'clean' | 'low' | 'medium' | 'high' | 'critical';

export interface RiskResultV3 {
  model: 'v3';
  totalRisk: number;
  level: RiskLevelV3;
  flagged: boolean;
  breakdown: RiskBreakdownV3[];
  evidenceQuality: EvidenceQuality;
  ignoredEvents: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function riskLevelV3(total: number): RiskLevelV3 {
  if (total >= RISK_BANDS_V3.CRITICAL) return 'critical';
  if (total >= RISK_BANDS_V3.HIGH) return 'high';
  if (total >= RISK_BANDS_V3.MEDIUM) return 'medium';
  if (total >= RISK_BANDS_V3.LOW) return 'low';
  return 'clean';
}

function eventSeconds(e: RiskEventInputV3, fallback: number): number {
  const ms = Number(e.metadata?.durationMs);
  if (Number.isFinite(ms) && ms > 0) return Math.min(ms / 1000, 3600);
  return fallback;
}

/** Which signal an event belongs to, its weight, and whether it is degraded (not scored). */
export function classifyEventV3(e: RiskEventInputV3, model: ModelV3 = MODEL_V3): { signal: string; units: number; degraded: boolean } | null {
  const m = e.metadata ?? {};
  switch (e.eventType) {
    case 'TAB_SWITCH':
      return { signal: m.type === 'visibility' ? 'TAB_HIDDEN' : 'FOCUS_LOST', units: 1, degraded: false };
    case 'COPY_PASTE': {
      if (m.action === 'paste' && m.fromExam !== true) {
        const len = Number(m.textLength);
        const units = Number.isFinite(len) && len >= 0 ? Math.min(1, len / model.params.pasteFullChars) : 1;
        return { signal: 'PASTE_EXTERNAL', units, degraded: false };
      }
      return { signal: 'CLIPBOARD_MINOR', units: 1, degraded: false };
    }
    case 'HEAD_AWAY': {
      const signal = m.direction === 'down' ? 'HEAD_DOWN' : m.direction === 'up' ? 'HEAD_UP' : 'HEAD_SIDE';
      return { signal, units: 1, degraded: m.lowLight === true };
    }
    case 'FACE_MISSING':
    case 'MULTIPLE_FACES':
    case 'PHONE_DETECTED':
      return { signal: e.eventType, units: 1, degraded: m.lowLight === true };
    default: {
      const id = Object.keys(model.signals).find((k) => model.signals[k].source === e.eventType);
      return id ? { signal: id, units: 1, degraded: false } : null;
    }
  }
}

function describe(s: RiskSignalV3, count: number, seconds: number | null, maxConf: number | null, degraded: boolean): string {
  const times = `${count} time${count === 1 ? '' : 's'}`;
  let text = `Candidate ${s.phrase} ${times}`;
  if (seconds !== null) text += ` (${Math.round(seconds)}s in total)`;
  if (maxConf !== null) text += `, peak detector confidence ${Math.round(maxConf * 100)}%`;
  if (degraded) text += ', in low light: the camera could not judge this reliably, so it is not scored';
  return text + '.';
}

/**
 * Score a list of raw telemetry events with model v3.
 */
export function scoreEventsV3(events: RiskEventInputV3[], model: ModelV3 = MODEL_V3): RiskResultV3 {
  const groups = new Map<string, { degraded: boolean; signal: string; list: RiskEventInputV3[]; units: number }>();
  let ignored = 0;
  let lowLightSec = 0;
  let env: EvidenceQuality['environmentCheck'] = null;
  let cameraLost = false;

  for (const e of events) {
    if (e.eventType === 'LOW_LIGHT') lowLightSec += eventSeconds(e, 0);
    if (e.eventType === 'ENV_CHECK') env = { meanLuma: Number(e.metadata?.meanLuma), lowLight: e.metadata?.lowLight === true };
    if (e.eventType === 'CAMERA_UNAVAILABLE') cameraLost = true;
    if (INFORMATIONAL_EVENTS_V3.has(e.eventType)) continue;
    const c = classifyEventV3(e, model);
    if (!c) {
      ignored++;
      continue;
    }
    const key = c.degraded ? `${c.signal}_LOW_LIGHT` : c.signal;
    const g = groups.get(key) ?? { degraded: c.degraded, signal: c.signal, list: [], units: 0 };
    g.list.push(e);
    g.units += c.units;
    groups.set(key, g);
  }

  const breakdown: RiskBreakdownV3[] = [];
  let survival = 1;
  let hardHit = false;
  let unscored = 0;

  for (const [key, g] of groups) {
    const s = model.signals[g.signal];
    const count = g.list.length;
    const seconds = s.kind === 'duration' || s.source === 'HEAD_AWAY'
      ? g.list.reduce((sum, e) => sum + eventSeconds(e, s.defaultSeconds ?? 1), 0)
      : null;
    const evidence = s.kind === 'duration' ? (seconds as number) : s.kind === 'units' ? g.units : count;
    let contribution = 0;
    if (!g.degraded) {
      contribution = s.hard ? 100 : s.cap * (1 - Math.exp(-evidence / s.scale));
      if (s.hard) hardHit = true;
      survival *= 1 - contribution / 100;
    } else {
      unscored += count;
    }

    const confs = g.list.map((e) => Number(e.metadata?.confidence)).filter((c) => Number.isFinite(c));
    const maxConfidence = confs.length ? Math.max(...confs) : null;
    const times = g.list.map((e) => e.timestamp).filter(Number.isFinite);

    breakdown.push({
      signal: key,
      eventType: s.source,
      label: g.degraded ? `${s.label} (low light, not scored)` : s.label,
      category: g.degraded ? 'environment' : s.category,
      count,
      durationSec: seconds === null ? null : round1(seconds),
      evidenceUnits: round3(evidence),
      contributedRisk: round1(contribution),
      maxRisk: g.degraded ? 0 : s.cap,
      attributedRisk: 0,
      firstAt: times.length ? Math.min(...times) : null,
      lastAt: times.length ? Math.max(...times) : null,
      maxConfidence: maxConfidence === null ? null : round1(maxConfidence * 100) / 100,
      hard: !!s.hard,
      scored: !g.degraded,
      evidence: describe(s, count, seconds, maxConfidence, g.degraded),
    });
  }

  const total = hardHit ? 100 : round1(100 * (1 - survival));

  // Additive attribution, exactly as in v2: shares of -ln(1 - c_i) sum to the total.
  const logs = breakdown.map((b) => (b.hard && b.scored ? Infinity : -Math.log(Math.max(1e-9, 1 - b.contributedRisk / 100))));
  const hardCount = breakdown.filter((b) => b.hard && b.scored).length;
  const logSum = logs.reduce((a, b) => (Number.isFinite(b) ? a + b : a), 0);
  breakdown.forEach((b, i) => {
    if (hardHit) b.attributedRisk = b.hard && b.scored ? round1(100 / hardCount) : 0;
    else b.attributedRisk = logSum > 0 ? round1((total * logs[i]) / logSum) + 0 : 0; // + 0 turns -0 into 0
  });
  breakdown.sort((a, b) => b.attributedRisk - a.attributedRisk || b.contributedRisk - a.contributedRisk || b.count - a.count || a.signal.localeCompare(b.signal));

  const reasons: string[] = [];
  if (env?.lowLight) reasons.push(`environment check: camera image too dark at the start (mean brightness ${env.meanLuma}/255)`);
  if (lowLightSec >= model.params.degradedLowLightSec) reasons.push(`low light for ${Math.round(lowLightSec)}s`);
  if (unscored > 0) reasons.push(`${unscored} camera event${unscored === 1 ? '' : 's'} recorded in low light, not scored`);
  if (cameraLost) reasons.push('camera unavailable for part of the session');

  return {
    model: 'v3',
    totalRisk: total,
    level: riskLevelV3(total),
    flagged: total >= model.flag,
    breakdown,
    evidenceQuality: { degraded: reasons.length > 0, reasons, lowLightSec: round1(lowLightSec), unscoredEvents: unscored, environmentCheck: env },
    ignoredEvents: ignored,
  };
}
