import { KNOWN_EVENT_TYPES } from '../../ai/risk-engine/index.js';
import { HONEST_PROFILES, SUSPICIOUS_PROFILES } from '../src/sim/scenarios.js';
import { HELDOUT_VARIANTS, HELDOUT_SEED, HELDOUT_PER_VARIANT, generateHeldoutSessions, variantSeed } from '../src/sim/heldout.js';

// Structural checks on the held-out generator. These never score a session.
describe('held-out session scripts', () => {
  const sessions = generateHeldoutSessions(0);

  it('is deterministic', () => {
    expect(generateHeldoutSessions(0)).toEqual(sessions);
  });

  it('has 30 sessions per variant, honest and cheating variants', () => {
    expect(sessions).toHaveLength(HELDOUT_VARIANTS.length * HELDOUT_PER_VARIANT);
    for (const v of HELDOUT_VARIANTS) expect(sessions.filter((s) => s.variant === v.name)).toHaveLength(HELDOUT_PER_VARIANT);
    expect(HELDOUT_VARIANTS.some((v) => v.honest)).toBe(true);
    expect(HELDOUT_VARIANTS.some((v) => !v.honest)).toBe(true);
  });

  it('shares no behaviour names or seeds with the tuning set', () => {
    const tuning = new Set<string>([...HONEST_PROFILES, ...SUSPICIOUS_PROFILES]);
    for (const v of HELDOUT_VARIANTS) expect(tuning.has(v.name)).toBe(false);
    expect(new Set(HELDOUT_VARIANTS.map((v) => v.name)).size).toBe(HELDOUT_VARIANTS.length);
    const seeds = HELDOUT_VARIANTS.map((_, i) => variantSeed(i));
    expect(new Set(seeds).size).toBe(seeds.length);
    expect(seeds).not.toContain(7);
    expect(variantSeed(0)).toBe(HELDOUT_SEED);
  });

  it('only emits event types the API accepts, inside the exam window', () => {
    for (const s of sessions) {
      for (const e of s.events) {
        expect(KNOWN_EVENT_TYPES).toContain(e.eventType);
        expect(e.timestamp).toBeGreaterThanOrEqual(0);
        expect(e.timestamp).toBeLessThanOrEqual(s.examMinutes * 60_000);
      }
    }
  });

  it('episode durations respect the client detector minimums', () => {
    const min: Record<string, number> = { HEAD_AWAY: 3000, FACE_MISSING: 5000, MULTIPLE_FACES: 2000 };
    for (const s of sessions) {
      for (const e of s.events) {
        if (min[e.eventType] !== undefined) expect(e.metadata.durationMs as number).toBeGreaterThanOrEqual(min[e.eventType]);
      }
    }
  });
});
