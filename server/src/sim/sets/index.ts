// ============================================
// SIEGE — Registered scenario sets
// ============================================
// `npm run eval:risk` scores every set listed here, in order,
// and checks every number against docs/results/expected/<name>.json.
// `npm run eval:set -- <name>` scores one set.
//
// To add a set: put it in this folder as <name>.ts (default
// export from defineSet, see docs/HELDOUT_SPEC.md), import it
// below and append it to SETS.
// ============================================

import type { ScenarioSet } from '../behaviour/sets.js';
import { tuningSet } from './tuning.js';
import { heldoutV1Set } from './heldout_v1.js';
import heldoutBlindSet from './heldout_blind.js';

export const SETS: ScenarioSet[] = [tuningSet, heldoutV1Set, heldoutBlindSet];
