// ============================================
// SIEGE — Held-out scripted sessions
// ============================================
// A second, frozen set of scripted sessions used only to
// MEASURE the risk score, never to tune it.
//
// Who and when: written on 2026-12-10 by Claude (an AI coding
// agent, Claude Opus 5.5) at Sasi Visvan's request, AFTER the
// risk model and review threshold were frozen in commit
// e3ab800 (server/src/sim/frozen.ts), and committed before any
// of these sessions had been scored. The author had read the
// frozen weights and the tuning-set results before writing
// them, so the set is not blind to the model; it is held out
// in the sense that nothing in the model was chosen on it.
//
// How it differs from the tuning set (scenarios.ts, seed 7):
//  - different seeds (one per behaviour, from HELDOUT_SEED),
//  - a different baseline noise model and exam lengths of
//    30-90 minutes instead of a fixed 45,
//  - behaviour variants the tuning set never contained:
//    honest candidates with long natural glances away, a dim
//    room for the whole exam, a second monitor that is attached
//    but switched off, focus-stealing notifications, someone
//    walking past, editing their own code; cheaters who keep
//    every signal low (one or two events each), who cheat once,
//    who read notes below the camera, who get help from someone
//    off camera, who read from a second monitor, who run an
//    assistant in a split screen, or who swap with another person.
//
// These are still hand-written scripts, not real candidates.
// ============================================

import { makeRng, episodes, counts, type Rng, type SimEvent } from './scenarios.js';

export const HELDOUT_SEED = 20261210;
export const HELDOUT_PER_VARIANT = 30;

export interface HeldoutVariant {
  name: string;
  honest: boolean;
  /** One-line description of the behaviour, used in the results table. */
  description: string;
  generate: (rng: Rng, start: number, ms: number, ev: SimEvent[]) => void;
}

/** Noise every held-out candidate produces, honest or not (differs from the tuning baseline). */
function heldoutBaseline(rng: Rng, start: number, ms: number, ev: SimEvent[]) {
  episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(0, 3), 3, 9);
  if (rng.chance(0.2)) counts(rng, ev, start, ms, 'TAB_SWITCH', 1, () => ({ type: 'blur' }));
  if (rng.chance(0.2)) episodes(rng, ev, start, ms, 'FACE_MISSING', 1, 5, 12);
}

export const HELDOUT_VARIANTS: HeldoutVariant[] = [
  // ---------------- honest ----------------
  {
    name: 'honest_long_glances',
    honest: true,
    description: 'thinks by looking away: 4-10 glances of 8-25 s',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(4, 10), 8, 25, { direction: rng.chance(0.5) ? 'up' : 'side' });
    },
  },
  {
    name: 'honest_poor_lighting',
    honest: true,
    description: 'room lit only by the screen: face lost 3-8 times for 5-25 s, landmark noise, 25% chance of one weak phone false positive',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'FACE_MISSING', rng.int(3, 8), 5, 25, { reason: 'low_light' });
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(1, 4), 3, 6);
      if (rng.chance(0.25)) counts(rng, ev, start, ms, 'PHONE_DETECTED', 1, () => ({ confidence: +rng.range(0.5, 0.62).toFixed(2) }));
    },
  },
  {
    name: 'honest_second_monitor_off',
    honest: true,
    description: 'external monitor attached but switched off: extended display reported once (twice after a reload)',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'MULTI_SCREEN', rng.chance(0.3) ? 2 : 1);
      if (rng.chance(0.2)) counts(rng, ev, start, ms, 'WINDOW_RESIZE', 1, () => ({ reason: 'display_change' }));
    },
  },
  {
    name: 'honest_notifications',
    honest: true,
    description: 'OS notifications / update prompts steal focus 1-3 times; 40% press Esc once and leave fullscreen',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'TAB_SWITCH', rng.int(1, 3), () => ({ type: 'blur' }));
      if (rng.chance(0.4)) counts(rng, ev, start, ms, 'FULLSCREEN_EXIT', 1);
    },
  },
  {
    name: 'honest_family_walks_by',
    honest: true,
    description: 'someone passes behind once (second face 2-5 s), candidate turns to them; 30% get up to close the door',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'MULTIPLE_FACES', 1, 2, 5);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', 1, 3, 8, { direction: 'side' });
      if (rng.chance(0.3)) episodes(rng, ev, start, ms, 'FACE_MISSING', 1, 5, 15);
    },
  },
  {
    name: 'honest_own_code_edits',
    honest: true,
    description: 'copies / pastes its own code inside the editor 1-4 times, right-clicks out of habit',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'COPY_PASTE', rng.int(1, 4), () => ({ action: rng.chance(0.5) ? 'copy' : 'paste', textLength: rng.int(5, 80) }));
      counts(rng, ev, start, ms, 'CONTEXT_MENU', rng.int(0, 3));
      if (rng.chance(0.3)) counts(rng, ev, start, ms, 'KEYSTROKE_ANOMALY', 1);
    },
  },

  // ---------------- cheating ----------------
  {
    name: 'low_and_slow',
    honest: false,
    description: 'keeps every signal low: 1 tab switch, 2-3 glances of 5-10 s, and 50/50 each a shrunk window, a paste, an Esc; 30% a devtools shortcut',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'TAB_SWITCH', 1, () => ({ type: 'visibility' }));
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(2, 3), 5, 10);
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'WINDOW_RESIZE', 1);
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'COPY_PASTE', 1, () => ({ action: 'paste', textLength: rng.int(30, 300) }));
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'FULLSCREEN_EXIT', 1);
      if (rng.chance(0.3)) counts(rng, ev, start, ms, 'SHORTCUT_BLOCKED', 1, () => ({ key: 'F12' }));
    },
  },
  {
    name: 'occasional_lookup',
    honest: false,
    description: 'looks answers up in another tab twice over the exam; 70% paste one answer back',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'TAB_SWITCH', 2, () => ({ type: 'visibility' }));
      if (rng.chance(0.7)) counts(rng, ev, start, ms, 'COPY_PASTE', 1, () => ({ action: 'paste', textLength: rng.int(50, 400) }));
    },
  },
  {
    name: 'single_phone_glance',
    honest: false,
    description: 'checks a phone once for 8-15 s; the phone detector catches it half the time',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', 1, 8, 15, { direction: 'down' });
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'PHONE_DETECTED', 1, () => ({ confidence: +rng.range(0.5, 0.75).toFixed(2) }));
    },
  },
  {
    name: 'single_tab_lookup',
    honest: false,
    description: 'one tab switch to search an answer; 40% paste it',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'TAB_SWITCH', 1, () => ({ type: 'visibility' }));
      if (rng.chance(0.4)) counts(rng, ev, start, ms, 'COPY_PASTE', 1, () => ({ action: 'paste', textLength: rng.int(50, 400) }));
    },
  },
  {
    name: 'notes_below_camera',
    honest: false,
    description: 'reads notes on the desk below the camera: 6-14 short downward glances of 3-8 s',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(6, 14), 3, 8, { direction: 'down' });
    },
  },
  {
    name: 'offcam_helper',
    honest: false,
    description: 'helper sits off camera: 5-12 sideways glances of 3-10 s; 40% a burst of dictated typing',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(5, 12), 3, 10, { direction: 'side' });
      if (rng.chance(0.4)) counts(rng, ev, start, ms, 'KEYSTROKE_ANOMALY', 1);
    },
  },
  {
    name: 'second_monitor_reader',
    honest: false,
    description: 'reads answers on a second display: extended display once, 4-10 sideways glances of 5-15 s; 30% a shrunk window',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'MULTI_SCREEN', 1);
      episodes(rng, ev, start, ms, 'HEAD_AWAY', rng.int(4, 10), 5, 15, { direction: 'side' });
      if (rng.chance(0.3)) counts(rng, ev, start, ms, 'WINDOW_RESIZE', 1);
    },
  },
  {
    name: 'split_screen_assistant',
    honest: false,
    description: 'shrinks the exam window beside a chatbot, focus leaves 2-6 times; 50% try to paste 1-2 times',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      counts(rng, ev, start, ms, 'WINDOW_RESIZE', 1);
      counts(rng, ev, start, ms, 'TAB_SWITCH', rng.int(2, 6), () => ({ type: 'blur' }));
      if (rng.chance(0.5)) counts(rng, ev, start, ms, 'COPY_PASTE', rng.int(1, 2), () => ({ action: 'paste', textLength: rng.int(100, 900) }));
    },
  },
  {
    name: 'impersonator_swap',
    honest: false,
    description: 'another person takes over once: face gone 15-40 s and two faces for 2-6 s during the swap',
    generate: (rng, start, ms, ev) => {
      heldoutBaseline(rng, start, ms, ev);
      episodes(rng, ev, start, ms, 'FACE_MISSING', 1, 15, 40, { reason: 'swap' });
      episodes(rng, ev, start, ms, 'MULTIPLE_FACES', 1, 2, 6);
    },
  },
];

/** Seed for one variant: independent of the order variants are run in. */
export function variantSeed(index: number): number {
  return HELDOUT_SEED + 7919 * index;
}

/** All held-out sessions, deterministic: `perVariant` sessions per variant. */
export function generateHeldoutSessions(start = 0, perVariant = HELDOUT_PER_VARIANT) {
  const out: Array<{ variant: string; honest: boolean; examMinutes: number; events: SimEvent[] }> = [];
  HELDOUT_VARIANTS.forEach((v, i) => {
    const rng = makeRng(variantSeed(i));
    for (let k = 0; k < perVariant; k++) {
      const examMinutes = rng.int(30, 90);
      const ev: SimEvent[] = [];
      v.generate(rng, start, examMinutes * 60_000, ev);
      out.push({ variant: v.name, honest: v.honest, examMinutes, events: ev.sort((a, b) => a.timestamp - b.timestamp) });
    }
  });
  return out;
}
