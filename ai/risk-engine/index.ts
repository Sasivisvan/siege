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

// Model v3 (current server scorer)
export { scoreEventsV3, classifyEventV3, riskLevelV3, MODEL_V3 } from './scorerV3';
export type { RiskEventInputV3, RiskBreakdownV3, RiskResultV3, RiskLevelV3, EvidenceQuality, ModelV3 } from './scorerV3';
export { RISK_SIGNALS_V3, PARAMS_V3, RISK_BANDS_V3, INFORMATIONAL_EVENTS_V3, KNOWN_EVENT_TYPES_V3 } from './signalsV3';
export type { RiskSignalV3 } from './signalsV3';
