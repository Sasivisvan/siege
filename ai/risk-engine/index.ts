// ============================================
// SIEGE — Risk Engine Public API
// ============================================

export { scoreEvents, calculateRisk, riskLevel } from './scorer';
export type { RiskEventInput, EventCount, RiskBreakdown, RiskResult, RiskLevel } from './scorer';

export { explainRisk } from './explainer';

export {
  RISK_SIGNALS,
  RISK_WEIGHTS,
  RISK_BANDS,
  INFORMATIONAL_EVENTS,
  KNOWN_EVENT_TYPES,
} from './weights';
export type { RiskSignal, RiskWeight, EvidenceKind } from './weights';

export { ACCEPTED_EVENT_TYPES, CLIENT_INFO_EVENTS } from './events';
