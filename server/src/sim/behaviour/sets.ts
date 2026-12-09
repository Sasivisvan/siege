// ============================================
// SIEGE — Scenario sets
// ============================================
// A scenario set is a list of behaviours (honest or cheating),
// each scripted as raw behaviour and run for N sessions with
// its own seed. `npm run eval:risk` scores every registered set
// (server/src/sim/sets/index.ts) through the real API.
//
// New sets are written with `defineSet` (see docs/HELDOUT_SPEC.md):
//
//   export default defineSet({
//     name: 'heldout_v2', title: '...', writtenBy: '...', writtenOn: '2026-12-11',
//     baseSeed: 4242, sessionsPerBehaviour: 30, examMinutes: [30, 90],
//     behaviours: [
//       { name: 'honest_example', honest: true, description: '...',
//         script: (s, rng) => { s.lookAway({ at: rng.range(60, s.examSeconds), seconds: 6, direction: 'up' }); } },
//     ],
//   });
// ============================================

import { makeRng, type Rng } from '../scenarios.js';
import { SessionScript } from './script.js';
import { renderSession, type TelemetryEvent } from './render.js';

export interface ScenarioSession {
  group: string;
  honest: boolean;
  examMinutes: number;
  events: TelemetryEvent[];
}

export type SetStatus = 'tuning' | 'seen' | 'blind';

export interface ScenarioSet {
  /** Identifier, also the file name in server/src/sim/sets/. */
  name: string;
  title: string;
  /** tuning: v2 was tuned on it; seen: v3 was tuned on it; blind: written after the v3 freeze, never tuned on. */
  status: SetStatus;
  /** Who wrote it, when, and what they knew (markdown). */
  provenance: string;
  /** Base name of docs/results/<resultsName>.md / .json. */
  resultsName: string;
  /** Seeds and sizes, recorded with the results. */
  reproducibility: Record<string, unknown>;
  groups: Array<{ name: string; honest: boolean; description?: string }>;
  /** Derived telemetry for every session (deterministic). */
  sessions(): ScenarioSession[];
  /** Legacy sets only: the same sessions rendered on one live timeline (diagnostic). */
  liveSessions?(): ScenarioSession[];
}

export interface BehaviourSpec {
  /** snake_case, unique within the set. */
  name: string;
  honest: boolean;
  /** One line: what the candidate and the environment do. */
  description: string;
  /** Exam length range in minutes for this behaviour (default: the set's). */
  examMinutes?: [number, number];
  /** Script one session. Use only `rng` for randomness so the set is reproducible. */
  script: (s: SessionScript, rng: Rng) => void;
}

export interface SetSpec {
  name: string;
  title: string;
  writtenBy: string;
  /** YYYY-MM-DD */
  writtenOn: string;
  /** What the author had read or not read before writing the set. */
  authorKnowledge: string;
  baseSeed: number;
  sessionsPerBehaviour: number;
  examMinutes: [number, number];
  behaviours: BehaviourSpec[];
}

/** Seed of behaviour i (independent of the order behaviours are run in). */
export const behaviourSeed = (baseSeed: number, index: number) => baseSeed + 7919 * index;

export function defineSet(spec: SetSpec): ScenarioSet {
  const names = new Set<string>();
  for (const b of spec.behaviours) {
    if (!/^[a-z0-9_]+$/.test(b.name)) throw new Error(`behaviour name must be snake_case: ${b.name}`);
    if (names.has(b.name)) throw new Error(`duplicate behaviour name: ${b.name}`);
    names.add(b.name);
  }
  if (!spec.behaviours.some((b) => b.honest) || !spec.behaviours.some((b) => !b.honest)) {
    throw new Error('a set needs at least one honest and one cheating behaviour');
  }
  return {
    name: spec.name,
    title: spec.title,
    status: 'blind',
    provenance: `Written by ${spec.writtenBy} on ${spec.writtenOn}. ${spec.authorKnowledge}`,
    resultsName: `${spec.name}_eval`,
    reproducibility: { baseSeed: spec.baseSeed, seeds: 'baseSeed + 7919*i', sessionsPerBehaviour: spec.sessionsPerBehaviour, examMinutes: spec.examMinutes },
    groups: spec.behaviours.map((b) => ({ name: b.name, honest: b.honest, description: b.description })),
    sessions() {
      const out: ScenarioSession[] = [];
      spec.behaviours.forEach((b, i) => {
        const rng = makeRng(behaviourSeed(spec.baseSeed, i));
        const [lo, hi] = b.examMinutes ?? spec.examMinutes;
        for (let k = 0; k < spec.sessionsPerBehaviour; k++) {
          const examMinutes = rng.int(lo, hi);
          const script = new SessionScript({ examMinutes, seed: rng.int(1, 2 ** 31 - 1) });
          b.script(script, rng);
          out.push({ group: b.name, honest: b.honest, examMinutes, events: renderSession(script) });
        }
      });
      return out;
    },
  };
}
