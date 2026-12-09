// ============================================
// SIEGE — Structural check of a scenario set (no scoring)
// ============================================
//   npm run sim:check -- <name>
//
// Renders every session of a registered set through the
// simulator and prints, per behaviour, how many sessions were
// generated and their exam lengths. It never scores a session
// and prints no telemetry, so a held-out writer can check a set
// runs before committing it (docs/HELDOUT_SPEC.md).
// ============================================

import { SETS } from './sets/index.js';

const name = process.argv[2];
const set = SETS.find((s) => s.name === name);
if (!set) {
  console.error(`Usage: npm run sim:check -- <name>. Registered sets: ${SETS.map((s) => s.name).join(', ')} (server/src/sim/sets/index.ts)`);
  process.exit(1);
}

const sessions = set.sessions();
const again = set.sessions();
const deterministic = JSON.stringify(sessions) === JSON.stringify(again);
console.log(`${set.name}: ${sessions.length} sessions, ${set.groups.length} behaviours (${set.groups.filter((g) => g.honest).length} honest, ${set.groups.filter((g) => !g.honest).length} cheating), deterministic: ${deterministic}`);
for (const g of set.groups) {
  const rs = sessions.filter((s) => s.group === g.name);
  const mins = rs.map((s) => s.examMinutes);
  console.log(`  ${g.honest ? 'honest  ' : 'cheating'} ${g.name}: ${rs.length} sessions, exam ${Math.min(...mins)}-${Math.max(...mins)} min`);
}
if (!deterministic) {
  console.error('The set is not deterministic: use only the rng passed to script() for randomness.');
  process.exit(1);
}
