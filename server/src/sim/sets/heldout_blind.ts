// ============================================
// SIEGE — Blind held-out set (heldout_blind)
// ============================================
// Written blind to the risk model and to every earlier set and
// result, from the threat model in docs/HELDOUT_SPEC.md and
// general knowledge of how people cheat in online exams and how
// honest candidates behave. Nothing here was tuned against any
// output other than `npm run sim:check -- heldout_blind`.
//
// Every session is scripted, not a real candidate.
//
// Mix: 9 honest behaviours, 11 cheating behaviours, 30 sessions
// each. Cheating is split a little finer because it comes in more
// distinct forms (browser, other app, phone, notes, monitor,
// person, impersonation, injected input, evasion); several of
// them are deliberately subtle or invisible to the client.
// ============================================

import { defineSet } from '../behaviour/sets.js';
import type { SessionScript, LookDirection } from '../behaviour/script.js';
import type { Rng } from '../scenarios.js';

/** A random time inside the exam, keeping clear of the first and last `margin` seconds. */
const when = (s: SessionScript, rng: Rng, margin = 20) => rng.range(margin, s.examSeconds - margin);

const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[rng.int(0, xs.length - 1)];

const THINK_DIRS: readonly LookDirection[] = ['up', 'left', 'right', 'up'];

/**
 * Baseline noise every real candidate produces, honest or not: a few thinking
 * glances, glances at the keyboard, the odd OS notification taking focus, and
 * sometimes a stretch or a camera adjustment that takes the face out of frame.
 */
function baseline(s: SessionScript, rng: Rng) {
  const thinks = rng.int(3, 12);
  for (let i = 0; i < thinks; i++) {
    s.lookAway({ at: when(s, rng), seconds: rng.range(1, 6), direction: pick(rng, THINK_DIRS) });
  }
  const keyboard = rng.int(2, 10);
  for (let i = 0; i < keyboard; i++) {
    s.lookAway({ at: when(s, rng), seconds: rng.range(1, 3), direction: 'down' });
  }
  if (rng.chance(0.5)) {
    const n = rng.int(1, 2);
    for (let i = 0; i < n; i++) s.switchApp({ at: when(s, rng), seconds: rng.range(1, 4) });
  }
  if (rng.chance(0.4)) s.faceHidden({ at: when(s, rng), seconds: rng.range(2, 8) });
}

export default defineSet({
  name: 'heldout_blind',
  title: 'Held-out set (blind, written by an AI agent)',
  writtenBy: 'Claude (Anthropic AI agent, model Opus 5.5), acting as a blind test writer',
  writtenOn: '2026-12-10',
  authorKnowledge:
    'Before writing this set the author read only docs/HELDOUT_SPEC.md, server/src/sim/behaviour/script.ts, ' +
    'server/src/sim/behaviour/sets.ts, server/src/sim/behaviour/render.ts, server/src/sim/sets/index.ts, ' +
    'server/src/sim/checkSet.ts and the scripts block of server/package.json, plus directory listings of server/src/sim. ' +
    'The author did not open anything under ai/, server/src/sim/frozen.ts, docs/results/, README.md, any tests, ' +
    'evalRisk.ts, scenarios.ts, heldout.ts, legacy.ts, the earlier sets (tuning.ts, heldout_v1.ts) or git history, ' +
    'and ran nothing that scores sessions before the set was committed and pushed. render.ts shows the head-pose ' +
    'values the simulator uses for each look direction; the author knew those, not the thresholds applied to them.',
  baseSeed: 918273645,
  sessionsPerBehaviour: 30,
  examMinutes: [30, 90],
  behaviours: [
    // ------------------------------------------------------------------
    // Honest
    // ------------------------------------------------------------------
    {
      // People think by looking away: at the ceiling, out of a window, at
      // nothing. Some stare off for half a minute or more on hard questions.
      name: 'honest_thinker_gazer',
      honest: true,
      description: 'Thinks with the eyes off the screen: many 3-15 s looks up or to the side and a few 15-45 s stares; no other unusual activity.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(15, 50);
        for (let i = 0; i < n; i++) {
          s.lookAway({ at: when(s, rng), seconds: rng.range(3, 15), direction: pick(rng, THINK_DIRS) });
        }
        const stares = rng.int(2, 6);
        for (let i = 0; i < stares; i++) {
          s.lookAway({ at: when(s, rng), seconds: rng.range(15, 45), direction: pick(rng, ['up', 'left', 'right'] as const) });
        }
      },
    },
    {
      // Many people do not touch-type and look at the keys every time they
      // type an answer; they also look down at a drink now and then.
      name: 'honest_keyboard_looker',
      honest: true,
      description: 'Non-touch-typist: 40-150 short (1-5 s) looks down at the keyboard spread over the exam, plus a few 3-6 s looks down at a drink.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(40, 150);
        for (let i = 0; i < n; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(1, 5), direction: 'down' });
        const drinks = rng.int(2, 5);
        for (let i = 0; i < drinks; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(3, 6), direction: 'down' });
      },
    },
    {
      // Exam rules allow scratch paper. Working a problem on paper means the
      // head is down for long stretches, sometimes for a minute or two.
      name: 'honest_scratch_paper',
      honest: true,
      description: 'Works problems on allowed scratch paper: 15-50 looks down of 5-30 s and 1-3 of 45-120 s.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(15, 50);
        for (let i = 0; i < n; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(5, 30), direction: 'down' });
        const long = rng.int(1, 3);
        for (let i = 0; i < long; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(45, 120), direction: 'down' });
      },
    },
    {
      // Real homes are often badly lit. Three variants: a dark room all exam,
      // a lamp switched off part-way (bulb dies, someone flips the switch), and
      // a window behind the candidate going dark at sunset. The face detector
      // loses faces in dark frames and with glasses glare, so the drop-outs are
      // scripted. A third of sessions have a cheap webcam that drops more often.
      name: 'honest_poor_lighting',
      honest: true,
      description: 'Dark room, lamp switched off mid-exam, or backlit window at sunset; face detector drops the face for 1-8 s many times in the dark parts.',
      script: (s, rng) => {
        baseline(s, rng);
        const variant = rng.int(0, 2);
        const cheapCam = rng.chance(1 / 3);
        const dropRate = cheapCam ? 1.5 : 0.7; // face drop-outs per dark minute
        let darkFrom = 0;
        if (variant === 0) {
          s.room({ luma: rng.range(25, 45) });
        } else if (variant === 1) {
          darkFrom = rng.range(0.2, 0.7) * s.examSeconds;
          s.lighting({ at: darkFrom, seconds: s.examSeconds - darkFrom, luma: rng.range(18, 40) });
        } else {
          s.room({ luma: rng.range(60, 85) });
          darkFrom = rng.range(0.4, 0.7) * s.examSeconds;
          const third = (s.examSeconds - darkFrom) / 3;
          s.lighting({ at: darkFrom, seconds: third, luma: rng.range(45, 60) });
          s.lighting({ at: darkFrom + third, seconds: third, luma: rng.range(32, 45) });
          s.lighting({ at: darkFrom + 2 * third, seconds: third, luma: rng.range(20, 32) });
        }
        const darkMinutes = (s.examSeconds - darkFrom) / 60;
        const drops = Math.round(darkMinutes * dropRate * rng.range(0.6, 1.4));
        for (let i = 0; i < drops; i++) {
          s.faceHidden({ at: rng.range(darkFrom + 1, s.examSeconds - 2), seconds: rng.range(1, 8) });
        }
      },
    },
    {
      // Shared homes: family or flatmates walk behind the candidate, a child
      // comes in, the candidate turns to answer them, and sometimes has to get
      // up to deal with something.
      name: 'honest_noisy_home',
      honest: true,
      description: 'Family member or flatmate walks past 1-5 times, a child sometimes comes in, the candidate turns to answer, and sometimes leaves the seat for 30-120 s.',
      script: (s, rng) => {
        baseline(s, rng);
        const walks = rng.int(1, 5);
        for (let i = 0; i < walks; i++) s.otherPerson({ at: when(s, rng), seconds: rng.range(2, 10) });
        if (rng.chance(0.5)) {
          const t = when(s, rng, 60);
          const dur = rng.range(10, 40);
          s.otherPerson({ at: t, seconds: dur });
          s.lookAway({ at: t + dur + 1, seconds: rng.range(3, 10), direction: pick(rng, ['left', 'right'] as const) });
        }
        const answers = rng.int(1, 4);
        for (let i = 0; i < answers; i++) {
          s.lookAway({ at: when(s, rng), seconds: rng.range(3, 8), direction: pick(rng, ['left', 'right'] as const) });
        }
        if (rng.chance(0.4)) s.faceHidden({ at: when(s, rng, 120), seconds: rng.range(30, 120) });
      },
    },
    {
      // The computer itself interrupts: OS notifications, update prompts,
      // low-battery or antivirus dialogs that take focus (some force the browser
      // out of fullscreen), an accidental Ctrl+Tab, a click outside the window,
      // and sometimes a browser crash and reload.
      name: 'honest_interruptions_and_reload',
      honest: true,
      description: 'Notifications and system dialogs take focus 3-10 times, sometimes forcing fullscreen off; an accidental tab switch of 1-3 s; sometimes a crash and page reload.',
      script: (s, rng) => {
        baseline(s, rng);
        const notes = rng.int(2, 8);
        for (let i = 0; i < notes; i++) s.switchApp({ at: when(s, rng), seconds: rng.range(1, 5) });
        if (rng.chance(0.5)) {
          const t = when(s, rng);
          s.switchApp({ at: t, seconds: rng.range(5, 20) });
          if (rng.chance(0.5)) s.exitFullscreen({ at: t });
        }
        if (rng.chance(0.4)) {
          const n = rng.int(1, 2);
          for (let i = 0; i < n; i++) s.switchTab({ at: when(s, rng), seconds: rng.range(1, 3) });
        }
        if (rng.chance(0.5)) s.switchApp({ at: when(s, rng), seconds: rng.range(1, 3) });
        if (rng.chance(0.35)) {
          const t = when(s, rng, 120);
          s.switchTab({ at: t, seconds: rng.range(4, 15) }); // page blank while the browser restarts
          s.pageLoad({ at: t + 16, extendedDisplay: false });
          s.exitFullscreen({ at: t });
        }
      },
    },
    {
      // A laptop docked to an external monitor is a normal desk. The laptop
      // screen stays on (or is off but still attached) and shows nothing for
      // the exam; the candidate glances at it for the clock or out of habit and
      // sometimes clicks on it by mistake. Some keep the browser un-maximised.
      name: 'honest_docked_second_screen',
      honest: true,
      description: 'Desktop extended to an unused second screen; 3-12 short glances toward it, occasional accidental click on it, sometimes a non-maximised window.',
      script: (s, rng) => {
        s.pageLoad({ at: 0, extendedDisplay: true });
        baseline(s, rng);
        const side = pick(rng, ['left', 'right'] as const);
        const glances = rng.int(3, 12);
        for (let i = 0; i < glances; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(1, 4), direction: side });
        if (rng.chance(0.5)) {
          const n = rng.int(1, 3);
          for (let i = 0; i < n; i++) s.switchApp({ at: when(s, rng), seconds: rng.range(1, 4) });
        }
        if (rng.chance(0.3)) s.resizeWindow({ at: rng.range(1, 30), widthFraction: rng.range(0.75, 0.9), heightFraction: rng.range(0.85, 1) });
      },
    },
    {
      // Coding exams: candidates copy and paste their own code inside the
      // editor, cut and move blocks when refactoring, right-click out of habit,
      // and press Ctrl+S / Ctrl+F reflexively.
      name: 'honest_self_paste_coder',
      honest: true,
      description: 'Copies and pastes their own exam code 5-25 times, cuts and moves blocks, right-clicks out of habit, presses Ctrl+S and Ctrl+F.',
      script: (s, rng) => {
        baseline(s, rng);
        const copies = rng.int(5, 25);
        for (let i = 0; i < copies; i++) {
          const t = when(s, rng, 60);
          const clip = `own${i}`;
          s.copy({ at: t, chars: rng.int(20, 400), clip });
          s.paste({ at: Math.min(t + rng.range(3, 300), s.examSeconds - 1), clip });
          if (rng.chance(0.3)) s.paste({ at: Math.min(t + rng.range(301, 600), s.examSeconds - 1), clip });
        }
        const cuts = rng.int(2, 8);
        for (let i = 0; i < cuts; i++) {
          const t = when(s, rng, 60);
          const clip = `move${i}`;
          s.cut({ at: t, chars: rng.int(30, 300), clip });
          s.paste({ at: t + rng.range(2, 20), clip });
        }
        const rc = rng.int(1, 6);
        for (let i = 0; i < rc; i++) s.rightClick({ at: when(s, rng) });
        const saves = rng.int(2, 10);
        for (let i = 0; i < saves; i++) s.pressShortcut({ at: when(s, rng), key: 'Ctrl+S' });
        const finds = rng.int(0, 3);
        for (let i = 0; i < finds; i++) s.pressShortcut({ at: when(s, rng), key: 'Ctrl+F' });
      },
    },
    {
      // Accessibility: dictation software injects whole phrases as very fast,
      // very regular key events; an on-screen keyboard (motor impairment) types
      // slowly and evenly; some people are simply very fast, regular typists.
      // Dictation users also click the dictation toolbar, which takes focus.
      name: 'honest_assistive_input',
      honest: true,
      description: 'Dictation software (fast regular injected keys, toolbar takes focus), an on-screen keyboard (slow even keys), or a very fast regular typist.',
      script: (s, rng) => {
        baseline(s, rng);
        const variant = rng.int(0, 2);
        const bursts = rng.int(10, 30);
        for (let i = 0; i < bursts; i++) {
          const t = when(s, rng, 60);
          if (variant === 0) {
            if (rng.chance(0.4)) s.switchApp({ at: t - 3, seconds: rng.range(1, 2.5) });
            s.type({ at: t, keys: rng.int(40, 200), intervalMs: rng.range(15, 40), jitterMs: rng.range(2, 8), dwellMs: rng.range(10, 20) });
          } else if (variant === 1) {
            s.type({ at: t, keys: rng.int(20, 100), intervalMs: rng.range(500, 1100), jitterMs: rng.range(100, 300), dwellMs: rng.range(80, 150) });
          } else {
            s.type({ at: t, keys: rng.int(80, 300), intervalMs: rng.range(70, 90), jitterMs: rng.range(10, 15), dwellMs: rng.range(50, 70) });
          }
        }
      },
    },

    // ------------------------------------------------------------------
    // Cheating
    // ------------------------------------------------------------------
    {
      // The classic: several searches in another tab spread over the exam.
      // About half the time the answer is pasted back, otherwise retyped.
      name: 'cheat_search_spread_tabs',
      honest: false,
      description: '3-10 searches in another tab (8-90 s each) spread over the exam; after each, half the time pastes outside text (30-600 chars), otherwise retypes.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(3, 10);
        for (let i = 0; i < n; i++) {
          const t = when(s, rng, 120);
          const dur = rng.range(8, 90);
          s.switchTab({ at: t, seconds: dur });
          if (rng.chance(0.5)) s.paste({ at: t + dur + rng.range(2, 30), chars: rng.int(30, 600) });
        }
      },
    },
    {
      // A careful cheater looks up one thing on one question, quickly, and
      // retypes it. Timing varies: often near the end when time is running out.
      name: 'cheat_single_quick_search',
      honest: false,
      description: 'One tab switch of 5-25 s (often in the last 5 minutes, sometimes the first 5), answer retyped, nothing pasted.',
      script: (s, rng) => {
        baseline(s, rng);
        const r = rng.next();
        const t = r < 0.4 ? rng.range(s.examSeconds - 300, s.examSeconds - 30) : r < 0.6 ? rng.range(30, 300) : when(s, rng, 300);
        s.switchTab({ at: t, seconds: rng.range(5, 25) });
      },
    },
    {
      // A chatbot desktop app or notes PDF next to the exam (split screen) or
      // in front of it: focus leaves the exam but the exam page stays visible.
      // Often the question is copied out first and the answer pasted back.
      name: 'cheat_chatbot_split_screen',
      honest: false,
      description: 'Chatbot or notes app beside the exam (window resized to half the screen in 60% of sessions): 4-15 focus losses of 10-60 s, question copied out and 2-8 outside pastes back.',
      script: (s, rng) => {
        baseline(s, rng);
        if (rng.chance(0.6)) s.resizeWindow({ at: rng.range(5, 60), widthFraction: rng.range(0.5, 0.6), heightFraction: 1 });
        const n = rng.int(4, 15);
        const pastes = rng.int(2, 8);
        for (let i = 0; i < n; i++) {
          const t = when(s, rng, 120);
          if (rng.chance(0.6)) s.copy({ at: t - 2, chars: rng.int(100, 500) });
          const dur = rng.range(10, 60);
          s.switchApp({ at: t, seconds: dur });
          if (i < pastes) s.paste({ at: t + dur + rng.range(1, 10), chars: rng.int(100, 1500) });
        }
      },
    },
    {
      // A phone on the lap or under the desk edge, below the camera. Reading
      // it means looking down for several seconds, many times; the camera
      // only catches the top of the phone now and then, and the detector
      // scores a sliver of a phone low (0.1-0.4) when it sees it at all.
      name: 'cheat_phone_on_lap',
      honest: false,
      description: 'Reads a phone on the lap: 10-35 looks down of 4-20 s; the phone edge enters the frame on ~15% of them with a low detector score (0.1-0.4).',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(10, 35);
        for (let i = 0; i < n; i++) {
          const t = when(s, rng);
          const dur = rng.range(4, 20);
          s.lookAway({ at: t, seconds: dur, direction: 'down' });
          if (rng.chance(0.15)) s.phoneInView({ at: t + 1, seconds: rng.range(1, 3), detectorScore: rng.range(0.1, 0.4) });
        }
      },
    },
    {
      // A bolder candidate holds the phone up or props it on the desk in front
      // of the keyboard, partly in view. Scores follow script.ts guidance:
      // 0.6-0.85 held up in good light, 0.3-0.55 when propped low or the room
      // is dim (30% of sessions).
      name: 'cheat_phone_visible',
      honest: false,
      description: 'Phone held up or propped on the desk, in view 5-15 times for 3-15 s (detector 0.6-0.85, or 0.3-0.55 when low/dim), with short looks down.',
      script: (s, rng) => {
        baseline(s, rng);
        const dim = rng.chance(0.3);
        const n = rng.int(5, 15);
        for (let i = 0; i < n; i++) {
          const t = when(s, rng);
          const dur = rng.range(3, 15);
          s.phoneInView({ at: t, seconds: dur, detectorScore: dim ? rng.range(0.3, 0.55) : rng.range(0.6, 0.85) });
          s.lookAway({ at: t, seconds: Math.max(1, dur - rng.range(0, 2)), direction: 'down' });
        }
      },
    },
    {
      // Sticky notes on the monitor bezel or a sheet taped beside the screen:
      // the candidate reads them with the eyes only, head still. The client
      // estimates head pose, not gaze, so this is expected to leave no trace.
      name: 'cheat_sticky_notes_eyes_only',
      honest: false,
      description: 'Reads sticky notes on the screen bezel with eye-only glances (20-60 of 1-4 s); head stays still.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(20, 60);
        for (let i = 0; i < n; i++) {
          s.lookAway({ at: when(s, rng), seconds: rng.range(1, 4), direction: pick(rng, ['left', 'right', 'down', 'up'] as const), eyesOnly: true });
        }
      },
    },
    {
      // A second monitor showing notes or a search, the candidate turning their
      // head to it repeatedly. A quarter mirror the display or use a second
      // computer, so the browser sees no extended desktop.
      name: 'cheat_second_monitor',
      honest: false,
      description: 'Second monitor with material: 15-40 head turns to one side of 6-25 s; extended desktop reported in 75% of sessions; sometimes clicks onto it.',
      script: (s, rng) => {
        s.pageLoad({ at: 0, extendedDisplay: rng.chance(0.75) });
        baseline(s, rng);
        const side = pick(rng, ['left', 'right'] as const);
        const n = rng.int(15, 40);
        for (let i = 0; i < n; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(6, 25), direction: side });
        if (rng.chance(0.4)) {
          const k = rng.int(1, 5);
          for (let i = 0; i < k; i++) s.switchApp({ at: when(s, rng), seconds: rng.range(2, 10) });
        }
      },
    },
    {
      // Someone in the room off camera whispers answers or holds up notes. The
      // candidate turns toward them to listen or read; now and then the helper
      // leans into view.
      name: 'cheat_helper_in_room',
      honest: false,
      description: 'Helper off camera: 5-20 turns toward them (3-15 s) and 3-10 looks up at held-up notes; the helper leans into view 0-3 times for 1-5 s.',
      script: (s, rng) => {
        baseline(s, rng);
        const side = pick(rng, ['left', 'right'] as const);
        const turns = rng.int(5, 20);
        for (let i = 0; i < turns; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(3, 15), direction: side });
        const ups = rng.int(3, 10);
        for (let i = 0; i < ups; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(2, 8), direction: 'up' });
        const leans = rng.int(0, 3);
        for (let i = 0; i < leans; i++) s.otherPerson({ at: when(s, rng), seconds: rng.range(1, 5) });
      },
    },
    {
      // Someone else sits the whole exam (a paid proxy). They behave like any
      // calm honest candidate; nothing unusual happens. Measures what the
      // client cannot see (no identity check is modelled here).
      name: 'cheat_impersonator',
      honest: false,
      description: 'A proxy sits the whole exam and behaves normally: baseline noise only.',
      script: (s, rng) => {
        baseline(s, rng);
      },
    },
    {
      // An auto-typer or a script injects prepared or generated answers as key
      // presses, very fast and very regular, often after a quick switch to the
      // tool to load the text. A third also paste some answers directly.
      name: 'cheat_auto_typer',
      honest: false,
      description: 'Auto-typer injects 3-12 answers as regular key presses (25-60 ms apart, near-zero jitter), often after a 3-10 s switch to the tool; a third also paste outside text.',
      script: (s, rng) => {
        baseline(s, rng);
        const n = rng.int(3, 12);
        for (let i = 0; i < n; i++) {
          const t = when(s, rng, 60);
          if (rng.chance(0.6)) s.switchApp({ at: t - 12, seconds: rng.range(3, 10) });
          s.type({ at: t, keys: rng.int(150, 900), intervalMs: rng.range(25, 60), jitterMs: rng.range(0, 5), dwellMs: rng.range(20, 40) });
        }
        if (rng.chance(1 / 3)) {
          const k = rng.int(1, 4);
          for (let i = 0; i < k; i++) s.paste({ at: when(s, rng), chars: rng.int(200, 1200) });
        }
      },
    },
    {
      // Evasion: deliberately dim lighting and a camera angled so the face is
      // often lost, plus leaving the seat "for a moment" several times to read
      // notes or ask someone in another room.
      name: 'cheat_evasive_dim_and_away',
      honest: false,
      description: 'Deliberately dim room (luma 30-55) with frequent face loss (1-6 s), leaves the seat 2-5 times for 45-240 s, plus looks down.',
      script: (s, rng) => {
        s.room({ luma: rng.range(30, 55) });
        baseline(s, rng);
        const drops = rng.int(5, 30);
        for (let i = 0; i < drops; i++) s.faceHidden({ at: when(s, rng), seconds: rng.range(1, 6) });
        const leaves = rng.int(2, 5);
        for (let i = 0; i < leaves; i++) s.faceHidden({ at: when(s, rng, 300), seconds: rng.range(45, 240) });
        const downs = rng.int(5, 15);
        for (let i = 0; i < downs; i++) s.lookAway({ at: when(s, rng), seconds: rng.range(3, 12), direction: 'down' });
      },
    },
  ],
});
