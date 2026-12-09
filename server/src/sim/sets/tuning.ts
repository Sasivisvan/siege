// The tuning set: 9 profiles x 30 sessions, seed 7 (scenarios.ts), written as
// telemetry events for the v2 model and replayed through the raw-behaviour
// simulator (behaviour/legacy.ts). v2 and v3 were both tuned on it.

import { generateSession, makeRng, HONEST_PROFILES, SUSPICIOUS_PROFILES, type ProfileName } from '../scenarios.js';
import { replayLegacy, legacyToScript } from '../behaviour/legacy.js';
import { renderSession } from '../behaviour/render.js';
import type { ScenarioSet, ScenarioSession } from '../behaviour/sets.js';

export const TUNING_SEED = 7;
export const TUNING_PER_PROFILE = 30;
const PROFILES: ProfileName[] = [...HONEST_PROFILES, ...SUSPICIOUS_PROFILES];

function legacySessions() {
  const rng = makeRng(TUNING_SEED);
  const out: Array<{ group: ProfileName; events: ReturnType<typeof generateSession> }> = [];
  for (const p of PROFILES) for (let i = 0; i < TUNING_PER_PROFILE; i++) out.push({ group: p, events: generateSession(p, rng, 0, 45) });
  return out;
}

export const tuningSet: ScenarioSet = {
  name: 'tuning',
  title: 'Tuning set',
  status: 'tuning',
  provenance:
    'Written by the project before the v2 model (server/src/sim/scenarios.ts, seed 7). The v2 weights and threshold were chosen on it, ' +
    'and the v3 model was tuned on it too, so every model\'s numbers on it are optimistic.',
  resultsName: 'risk_eval',
  reproducibility: { seed: TUNING_SEED, perProfile: TUNING_PER_PROFILE, examMinutes: 45, mode: 'legacy replay' },
  groups: PROFILES.map((p) => ({ name: p, honest: HONEST_PROFILES.includes(p) })),
  sessions(): ScenarioSession[] {
    return legacySessions().map((s, i) => ({
      group: s.group, honest: HONEST_PROFILES.includes(s.group), examMinutes: 45,
      events: replayLegacy(s.events, 45, `tuning ${s.group} #${i}`),
    }));
  },
  liveSessions(): ScenarioSession[] {
    return legacySessions().map((s) => ({
      group: s.group, honest: HONEST_PROFILES.includes(s.group), examMinutes: 45, events: renderSession(legacyToScript(s.events, 45)),
    }));
  },
};
