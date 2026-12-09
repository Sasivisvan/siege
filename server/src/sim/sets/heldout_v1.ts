// Held-out set v1: 15 behaviours x 30 sessions (heldout.ts), written after the
// v2 freeze (e3ab800) and scored once for v2 (9617f1f). The v3 model was tuned
// on it, so for v3 it is seen data. Replayed through the raw-behaviour
// simulator (behaviour/legacy.ts).

import { generateHeldoutSessions, HELDOUT_VARIANTS, HELDOUT_SEED, HELDOUT_PER_VARIANT } from '../heldout.js';
import { replayLegacy, legacyToScript } from '../behaviour/legacy.js';
import { renderSession } from '../behaviour/render.js';
import type { ScenarioSet, ScenarioSession } from '../behaviour/sets.js';

export const heldoutV1Set: ScenarioSet = {
  name: 'heldout_v1',
  title: 'Held-out set v1',
  status: 'seen',
  provenance:
    'Written by Claude (an AI coding agent) on 2026-12-10 after the v2 freeze (e3ab800), committed before scoring (dcce445), ' +
    'scored once for v2 (9617f1f). The author had read the v2 weights. Held out for v2; the v3 model was tuned on it, so it is seen data for v3.',
  resultsName: 'heldout_eval',
  reproducibility: { baseSeed: HELDOUT_SEED, perVariant: HELDOUT_PER_VARIANT, examMinutes: [30, 90], mode: 'legacy replay' },
  groups: HELDOUT_VARIANTS.map((v) => ({ name: v.name, honest: v.honest, description: v.description })),
  sessions(): ScenarioSession[] {
    return generateHeldoutSessions(0).map((s, i) => ({
      group: s.variant, honest: s.honest, examMinutes: s.examMinutes,
      events: replayLegacy(s.events, s.examMinutes, `heldout_v1 ${s.variant} #${i}`),
    }));
  },
  liveSessions(): ScenarioSession[] {
    return generateHeldoutSessions(0).map((s) => ({
      group: s.variant, honest: s.honest, examMinutes: s.examMinutes, events: renderSession(legacyToScript(s.events, s.examMinutes)),
    }));
  },
};
