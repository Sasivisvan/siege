// ============================================
// SIEGE — Scripted candidate behaviour
// ============================================
// Generates telemetry event streams for honest and
// suspicious exam sessions. Used to seed the demo
// reviewer dashboard and by `npm run eval:risk`, which
// measures how the risk score separates the two groups.
//
// These are hand-written behaviour scripts with random
// variation (seeded PRNG), not recordings of real
// candidates. They encode the noise an honest candidate
// produces with the debounced detectors in the client
// (brief look-aways, a dropped face for a few seconds,
// an accidental Alt-Tab) and the patterns of common
// cheating strategies.
// ============================================

export interface SimEvent {
  eventType: string;
  timestamp: number;
  metadata: Record<string, unknown>;
}

export type ProfileName =
  | 'honest_calm'
  | 'honest_fidgety'
  | 'honest_bad_lighting'
  | 'phone_user'
  | 'helper_in_room'
  | 'tab_hopper'
  | 'copy_paster'
  | 'absent_candidate'
  | 'subtle_cheater';

export const HONEST_PROFILES: ProfileName[] = ['honest_calm', 'honest_fidgety', 'honest_bad_lighting'];
export const SUSPICIOUS_PROFILES: ProfileName[] = [
  'phone_user',
  'helper_in_room',
  'tab_hopper',
  'copy_paster',
  'absent_candidate',
  'subtle_cheater',
];

/** Mulberry32: small deterministic PRNG so runs are reproducible. */
export function makeRng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    range: (lo: number, hi: number) => lo + next() * (hi - lo),
    chance: (p: number) => next() < p,
  };
}

export type Rng = ReturnType<typeof makeRng>;

export function episodes(rng: Rng, out: SimEvent[], start: number, examMs: number, type: string, n: number, secLo: number, secHi: number, extra: Record<string, unknown> = {}) {
  for (let i = 0; i < n; i++) {
    out.push({
      eventType: type,
      timestamp: start + rng.int(0, examMs),
      metadata: { durationMs: Math.round(rng.range(secLo, secHi) * 1000), ...extra },
    });
  }
}

export function counts(rng: Rng, out: SimEvent[], start: number, examMs: number, type: string, n: number, meta: () => Record<string, unknown> = () => ({})) {
  for (let i = 0; i < n; i++) out.push({ eventType: type, timestamp: start + rng.int(0, examMs), metadata: meta() });
}

/**
 * Event stream for one session of `examMinutes`.
 */
export function generateSession(profile: ProfileName, rng: Rng, start = Date.now(), examMinutes = 45): SimEvent[] {
  const ms = examMinutes * 60_000;
  const ev: SimEvent[] = [];

  // Baseline noise every candidate produces, honest or not.
  const baseline = (lookAways: [number, number], blurP: number) => {
    // Head turned > threshold for >= 3 s (detector minimum), e.g. thinking
    episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(lookAways[0], lookAways[1]), 3, 7);
    if (rng.chance(blurP)) counts(rng, ev, start, ms, 'TAB_SWITCH', 1, () => ({ type: 'blur' }));
    if (rng.chance(0.15)) episodes(rng, ev, start, ms, 'FACE_MISSING', 1, 5, 9); // stretched / leaned out
  };

  switch (profile) {
    case 'honest_calm':
      baseline([0, 2], 0.15);
      break;
    case 'honest_fidgety':
      baseline([2, 5], 0.35);
      if (rng.chance(0.25)) counts(rng, ev, start, ms, 'CONTEXT_MENU', 1);
      if (rng.chance(0.2)) counts(rng, ev, start, ms, 'KEYSTROKE_ANOMALY', 1);
      break;
    case 'honest_bad_lighting':
      // Detector loses the face intermittently in a dim room
      baseline([0, 2], 0.15);
      episodes(rng, ev, start, ms, 'FACE_MISSING', rng.int(1, 3), 5, 10, { reason: 'low_light' });
      if (rng.chance(0.1)) counts(rng, ev, start, ms, 'PHONE_DETECTED', 1, () => ({ confidence: +rng.range(0.5, 0.6).toFixed(2) })); // false positive
      break;
    case 'phone_user':
      baseline([1, 3], 0.2);
      counts(rng, ev, start, ms, 'PHONE_DETECTED', rng.int(1, 3), () => ({ confidence: +rng.range(0.55, 0.9).toFixed(2) }));
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(4, 9), 5, 15, { direction: 'down' });
      break;
    case 'helper_in_room':
      baseline([1, 3], 0.2);
      episodes(rng, ev, start, ms, 'MULTIPLE_FACES', rng.int(1, 3), 3, 12);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(2, 6), 4, 12);
      break;
    case 'tab_hopper':
      baseline([1, 3], 0);
      counts(rng, ev, start, ms, 'TAB_SWITCH', rng.int(4, 10), () => ({ type: rng.chance(0.5) ? 'visibility' : 'blur' }));
      counts(rng, ev, start, ms, 'FULLSCREEN_EXIT', rng.int(1, 3));
      break;
    case 'copy_paster':
      baseline([0, 2], 0.3);
      counts(rng, ev, start, ms, 'COPY_PASTE', rng.int(2, 6), () => ({ action: 'paste', textLength: rng.int(40, 900) }));
      counts(rng, ev, start, ms, 'TAB_SWITCH', rng.int(1, 3));
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'KEYSTROKE_ANOMALY', rng.int(1, 2));
      break;
    case 'absent_candidate':
      baseline([0, 1], 0.2);
      episodes(rng, ev, start, ms, 'FACE_MISSING', rng.int(3, 6), 20, 90);
      break;
    case 'subtle_cheater':
      // Tries to stay under the radar: a couple of tab switches, longer glances
      // away, one shrunk window, one paste attempt.
      baseline([2, 4], 0);
      counts(rng, ev, start, ms, 'TAB_SWITCH', rng.int(2, 3));
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(3, 6), 8, 20);
      if (rng.chance(0.6)) counts(rng, ev, start, ms, 'WINDOW_RESIZE', 1);
      if (rng.chance(0.6)) counts(rng, ev, start, ms, 'COPY_PASTE', 1, () => ({ action: 'paste', textLength: rng.int(20, 200) }));
      break;
  }

  return ev.sort((a, b) => a.timestamp - b.timestamp);
}
