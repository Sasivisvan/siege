// ============================================
// SIEGE Server — Risk Engine
// ============================================
// Server-side risk recalculation from raw telemetry.
// NEVER trusts the frontend's math: the client only
// reports events; scoring happens here, using the shared
// explainable model v3 in ai/risk-engine (scorerV3.ts).
// ============================================

import mongoose from 'mongoose';
import { TelemetryEvent } from '../models/TelemetryEvent.js';
import { Session } from '../models/Session.js';
import { scoreEventsV3, explainRisk } from '../../../ai/risk-engine/index.js';
import type { RiskScore } from '../types/index.js';

/**
 * Recalculate the risk score for a session from all of its telemetry events,
 * persist it on the session, and return the full explainable breakdown.
 *
 * Sessions above the review threshold are marked `isFlagged` (they stay
 * `active`, so the candidate can still finish; the reviewer decides).
 */
export async function recalculateSessionRisk(sessionId: string): Promise<RiskScore> {
  const events = await TelemetryEvent.find(
    { sessionId: new mongoose.Types.ObjectId(sessionId) },
    { eventType: 1, timestamp: 1, metadata: 1, _id: 0 }
  ).lean();

  const result = scoreEventsV3(
    events.map((e) => ({
      eventType: e.eventType,
      timestamp: e.timestamp,
      metadata: (e.metadata as Record<string, unknown>) ?? {},
    }))
  );

  const session = await Session.findById(sessionId);
  if (session) {
    session.riskScore = result.totalRisk;
    session.riskLevel = result.level;
    if (result.flagged && !session.isFlagged) {
      session.isFlagged = true;
      console.warn(`🚨 Session ${sessionId} flagged for review: risk ${result.totalRisk}%`);
    }
    await session.save();
  }

  return {
    sessionId,
    totalRisk: result.totalRisk,
    level: result.level,
    flagged: result.flagged,
    breakdown: result.breakdown,
    evidenceQuality: result.evidenceQuality,
    explanation: explainRisk(result.totalRisk, result.breakdown, result.evidenceQuality.reasons),
    lastUpdated: Date.now(),
  };
}
