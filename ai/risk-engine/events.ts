// ============================================
// SIEGE — Accepted telemetry event types
// ============================================
// Every event type the server accepts: the scored signals and
// informational events of the frozen v2 table (weights.ts),
// plus informational events the client derives from raw
// behaviour (ai/client-vision, ai/client-signals):
//
//   ENV_CHECK       brightness check over the first frames
//   LOW_LIGHT       an episode of sustained low light
//   FOCUS_RETURNED  the candidate came back to the exam (away time)
//
// v2 never scores these (they are outside its signal table).
// ============================================

import { KNOWN_EVENT_TYPES } from './weights';

export const CLIENT_INFO_EVENTS = ['ENV_CHECK', 'LOW_LIGHT', 'FOCUS_RETURNED'] as const;

export const ACCEPTED_EVENT_TYPES: string[] = [...KNOWN_EVENT_TYPES, ...CLIENT_INFO_EVENTS];
