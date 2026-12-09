# Writing a blind held-out set for the SIEGE risk score

This document is for the person (or agent) who writes the next held-out set of scripted exam sessions. The set will measure a risk model that was frozen before you started (commit `717f89a`), together with the client code that derives events from behaviour and the simulator you will use. For the measurement to mean anything, you must write the set **without knowing how the model works or how it did on earlier sets**. Everything you need is in this document.

## 1. What you may and may not read

Until your set file is committed and pushed (step 5.4), **do not open, search, grep or diff**:

- `ai/` (all of it: the risk model in `ai/risk-engine/`, and the client code in `ai/client-vision/` and `ai/client-signals/` that turns behaviour into events, whose settings shape what gets reported),
- `server/src/sim/frozen.ts`,
- `docs/results/` (including `docs/results/expected/`),
- `README.md` (it describes the model and its results),
- `server/tests/` and `ai/tests/`,
- `server/src/sim/evalRisk.ts`, `server/src/sim/scenarios.ts`, `server/src/sim/heldout.ts`, `server/src/sim/sets/tuning.ts`, `server/src/sim/sets/heldout_v1.ts`, `server/src/sim/behaviour/legacy.ts` (earlier sets and the scoring runner),
- git history: commit messages and diffs (`git log`, `git show`, GitHub commit pages), and the repository's CI logs.

Do not run `npm test`, `npm run eval:risk`, `npm run eval:set` or anything that scores sessions before step 5.4.

You may read:

- this document,
- `server/src/sim/behaviour/script.ts` (the behaviour API, with comments),
- `server/src/sim/behaviour/sets.ts` (the set format),
- `server/src/sim/behaviour/render.ts` (how a script becomes camera frames and browser events),
- `server/src/sim/sets/index.ts` (where sets are registered),
- `server/src/sim/checkSet.ts` (the structural check),
- general knowledge and public sources about online exam cheating and proctoring.

If you open a forbidden file by accident, stop, say so in your commit message and in the set's `authorKnowledge` field, and let the reader judge the set.

Do not change any file outside the two you add or edit (step 4). In particular do not change `server/src/sim/behaviour/*`: those files are frozen together with the model, and a test fails if they change. If the API cannot express a behaviour you need, script the closest thing it can express, say so in the behaviour's description, and list it under "not expressible" in your commit message.

## 2. Threat model: what happens in real online exams

The set should reflect what real candidates do, not what is easy or hard for any particular detector. Aim for a mix that a proctoring team would recognise. Below is a starting list; add your own, drop what you think is unrealistic, and vary the details (how often, how long, when in the exam, how careful).

### Cheating

- **Looking things up in the browser**: one quick search, several searches spread over the exam, or a long session in another tab; sometimes pasting the answer back, sometimes retyping it.
- **Another application or window**: a chatbot desktop app, a notes app or a PDF next to the exam (split screen) or in front of it; focus leaves the exam but the exam page may stay visible.
- **A second device**: a phone in the hand, on the lap, propped against the screen or on the desk; a tablet; a smartwatch. Reading it means glancing down or to the side; a camera may or may not see the device.
- **Notes**: printed or handwritten notes on the desk, on the wall behind the monitor, sticky notes on the screen bezel (very small head movements, possibly eyes only).
- **A second monitor** showing material, with the candidate turning to it.
- **Help from another person**: someone in the room off camera (whispering, holding up notes, dictating), someone briefly in view, or remote help (screen sharing, remote desktop) that the camera never sees.
- **Impersonation**: someone else sits the whole exam (nothing unusual may happen at all), or swaps in for part of it.
- **Pasting prepared or generated answers**, or using an auto-typer that injects text as key presses.
- **Audio help** (an earpiece, a phone call): the client has no microphone, so only side effects (glances, pauses) are visible.
- **Evasion**: deliberately dim lighting, the camera angled away, eye-only glances with the head still, cheating only on one or two questions, cheating only at the very start or end, spreading small amounts over a long exam, leaving the seat "for a moment".

### Honest behaviour that can look suspicious

- **Thinking**: looking up, to the side, closing the eyes, staring at nothing for a long time.
- **Looking down for honest reasons**: at the keyboard (many people do not touch-type), at scratch paper that the exam rules allow, at a drink.
- **Camera and light problems**: a dark room, a window behind the candidate, a lamp switched off mid-exam, sunset, a low-quality or covered webcam, glasses glare, a face the detector struggles with in poor light. The face detector loses faces in dark frames.
- **Interruptions**: OS notifications, update prompts, low-battery or antivirus pop-ups that take focus; an accidental Ctrl+Tab or a click outside the window; a crash and page reload.
- **A normal desk setup**: a laptop docked to an external monitor, a second screen that is attached but unused or switched off.
- **Other people and pets**: a family member or roommate walking past, a child coming in, the candidate turning to answer them.
- **Editing their own work**: copying and pasting their own code inside the editor, pasting a function they wrote earlier in the exam, right-clicking out of habit.
- **Assistive technology and typing style**: dictation software, on-screen keyboards, very fast or very regular typists.
- **Physical needs**: stretching, adjusting the chair or camera, leaning out of frame briefly.

### Baseline noise

Every real candidate, honest or not, produces some of the above: a few thinking glances, an occasional notification, a moment out of frame. Give your cheating behaviours realistic baseline noise too, not only the cheating itself, and give honest behaviours variety rather than one clean pattern.

## 3. The raw-behaviour API

A session is a `SessionScript` (`server/src/sim/behaviour/script.ts`). You describe what the person and the environment do over time; the simulator turns that into the camera frames and browser events the real exam client would observe and runs them through the client's own code to produce the telemetry the server scores. You never write telemetry events yourself.

All times are **seconds from the start of the exam**. `at` must lie inside the exam (`0` to `s.examSeconds`); anything still going on when the exam ends is cut off there. Overlapping behaviour combines on one timeline (for example, two overlapping `faceHidden` periods are one long one; head turns are not visible while no face or several faces are in view).

### Camera: the person and the room

| Call | Meaning |
|---|---|
| `s.room({ luma })` | Brightness of the camera image for the whole exam: mean luma of the frame, 0 (black) to 255 (white), after the webcam's automatic exposure. The default is `DEFAULT_ROOM_LUMA` in `script.ts` (an ordinary lit room). |
| `s.lighting({ at, seconds, luma })` | Brightness changes for a period (lamp off, sun goes down, screen-lit face). |
| `s.lookAway({ at, seconds, direction, eyesOnly? })` | The head turns away from the screen: `'down'`, `'up'`, `'left'` or `'right'`. With `eyesOnly: true` only the eyes move; the client estimates head pose from face landmarks, not gaze, so it cannot see eye-only glances. |
| `s.faceHidden({ at, seconds })` | The camera sees no face of the candidate: they left the seat, leaned out of frame, covered the camera, or the face detector lost them (for example in the dark). The simulator does **not** add detector failures for you: if your candidate sits in a dark room, script the face drop-outs you expect. |
| `s.otherPerson({ at, seconds, count? })` | `count` other people (default 1) are visible to the camera. |
| `s.phoneInView({ at, seconds, detectorScore })` | A phone is in the camera's view; `detectorScore` (0 to 1) is what the in-browser phone detector outputs for it in each frame (0 = not detected). The ranges in the comment in `script.ts` are the simulator author's assumptions, not measurements; choose values you can justify and describe them. |
| `s.cameraStops({ at })` | The camera stops delivering frames (unplugged, permission revoked, taken by another app). Nothing is seen on camera afterwards. |

### Browser and keyboard

| Call | Meaning |
|---|---|
| `s.switchTab({ at, seconds })` | Another browser tab is shown; the exam page is hidden for `seconds`. |
| `s.switchApp({ at, seconds })` | Focus leaves the exam but the page stays visible: another window or app in front, a notification or dialog taking focus, a click on another screen. |
| `s.copy({ at, chars, clip? })`, `s.cut(...)` | Copies / cuts `chars` characters of text inside the exam. `clip` names the content so a later paste can refer to it. |
| `s.paste({ at, chars?, clip? })` | Pastes into the exam. With `clip` naming an earlier copy or cut in the same session, the pasted text is that exam text (`chars` defaults to its length). Without `clip` it is text from outside the exam (another tab, an app, prepared notes). The simulated exam allows copy and paste. |
| `s.rightClick({ at })` | Right-click (the exam blocks the context menu). |
| `s.pressShortcut({ at, key })` | A key combination, e.g. `'F12'`, `'Ctrl+Shift+I'`, `'Cmd+Alt+I'`, `'Ctrl+P'`, `'Ctrl+U'`, `'Ctrl+S'`, `'Ctrl+F'`. |
| `s.exitFullscreen({ at })` | Leaves fullscreen (Esc, or a system dialog forcing it). |
| `s.resizeWindow({ at, widthFraction, heightFraction })` | The browser window is resized to this fraction of the screen; `1, 1` is maximised again. |
| `s.pageLoad({ at, extendedDisplay })` | The exam page loads or reloads, and the browser reports whether the desktop spans more than one display. Script one at `at: 0` for a candidate whose desktop is extended; a reload repeats the check (it does not reset anything else in the simulator). |
| `s.type({ at, keys, intervalMs, jitterMs?, dwellMs? })` | Types `keys` characters, one every `intervalMs` on average with a random spread of `jitterMs`, each key held `dwellMs`. Ordinary typing needs no script (it produces nothing); use this for unusual input such as auto-typers, injected text or assistive tools. The guidance in the comment in `script.ts` is an assumption, not a measurement. |

Useful properties: `s.examSeconds`, `s.examMinutes`.

### Randomness

Your `script(s, rng)` function receives a seeded generator. Use it for every random choice, so the set is reproducible:

| Call | Returns |
|---|---|
| `rng.next()` | uniform in [0, 1) |
| `rng.range(lo, hi)` | uniform in [lo, hi) |
| `rng.int(lo, hi)` | integer in [lo, hi], inclusive |
| `rng.chance(p)` | `true` with probability `p` |

Do not use `Math.random()`, the clock, or anything else outside `rng`.

### What the simulator does not model

No audio. No gaze (only head pose). No screen sharing or remote desktop, virtual machines, or a second computer, except through their visible side effects. No network failures or heartbeats. No Safe Exam Browser (the simulated exam runs in an ordinary browser). The camera is analysed about once a second, so very short events may fall between frames, as in the real client. Behaviours that leave no trace are still worth including if they are part of the threat model: they measure what the system cannot see.

## 4. Where to put the set

1. Create `server/src/sim/sets/heldout_v2.ts` (use the next free name if that one exists):

```ts
import { defineSet } from '../behaviour/sets.js';

export default defineSet({
  name: 'heldout_v2',                     // must match the file name
  title: 'Held-out set v2 (blind)',
  writtenBy: 'who you are (person, or agent and model)',
  writtenOn: 'YYYY-MM-DD',
  authorKnowledge: 'What you read before writing this set, and what you did not read.',
  baseSeed: 123456789,                    // pick a new number; behaviour i uses baseSeed + 7919*i
  sessionsPerBehaviour: 30,
  examMinutes: [30, 90],                  // exam length range in minutes (per session, drawn from rng)
  behaviours: [
    {
      // illustration of the format only: write your own behaviours from section 2
      name: 'honest_example_keyboard_looker',   // snake_case, unique
      honest: true,
      description: 'one line: what the person and the environment do',
      script: (s, rng) => {
        const glances = rng.int(5, 20);
        for (let i = 0; i < glances; i++) {
          s.lookAway({ at: rng.range(0, s.examSeconds), seconds: rng.range(1, 4), direction: 'down' });
        }
      },
    },
    // ... more honest and cheating behaviours
  ],
});
```

   Each behaviour can override `examMinutes`. A set needs at least one honest and one cheating behaviour. Do not reuse seeds 7 or 20261210 (earlier sets). Aim for several honest and several cheating behaviours, enough sessions per behaviour for stable rates (30 per behaviour was used before), and a ratio of honest to cheating behaviours you can justify.

2. Register it in `server/src/sim/sets/index.ts`: import it and append it to `SETS`.

3. Check that it runs (renders every session, deterministic, no scoring, no telemetry printed):

```bash
npm run sim:check -- heldout_v2
```

## 5. Protocol

1. Read only what section 1 allows.
2. Write the set from the threat model (section 2) and the API (section 3). Do not tune behaviours against any output other than `sim:check`.
3. Run `npm run sim:check -- heldout_v2` until it passes.
4. Commit the set file and the one-line registration **before scoring anything**, and push to `main`. The commit message should say who wrote the set, when, that it was written blind to the model and its results, what was read, and any behaviour that could not be expressed.
5. Score it:

```bash
npm run eval:set -- heldout_v2
```

   This sends every session through the real API, scores it with the frozen model and the earlier models, and writes `docs/results/heldout_v2_eval.md`, `docs/results/heldout_v2_eval.json` and, on the first run, `docs/results/expected/heldout_v2.json` (the numbers the drift check will hold the set to). The run fails if any frozen file was changed.
6. Commit those three files as a separate commit and push. After that, `npm run eval:risk` re-scores every registered set and fails if any number differs.
7. Do not edit the set after step 4. If you find a bug in a script after scoring, leave the committed set and its results as they are, report the bug, and write the fix as a new set (`heldout_v3`, new seed) with a note on what changed and that its author had seen the earlier results.
