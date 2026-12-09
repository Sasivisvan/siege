// ============================================
// SIEGE — From raw behaviour to client telemetry
// ============================================
// Renders a SessionScript into what the exam client observes
// (camera frames: face count, head pose, phone score, frame
// brightness; DOM events: blur / visibility / focus,
// clipboard, keys, fullscreen, resize, display layout) and
// runs it through the client's own derivation code:
//
//   EpisodeTracker, HeadPoseBaseline   ai/client-vision
//   BrowserSignals, KeystrokeAnalyzer  ai/client-signals
//
// Two modes:
//
//   live    (renderSession)  one timeline, frames every second,
//           exactly like the client: overlapping behaviour
//           merges, long episodes are reported in chunks,
//           episode lengths are quantised to the frame interval.
//           New scenario sets use this.
//
//   replay  (renderReplay)   every clip is derived on its own,
//           with frames at the clip's start and end and no
//           chunking. Only for the two legacy sets, which were
//           written as independent telemetry events; replay
//           reproduces those events exactly (legacy.ts checks it).
// ============================================

import { EpisodeTracker, type FrameObservation, type EpisodeConfig } from '../../../../ai/client-vision/episodes.js';
import { HeadPoseBaseline, type HeadPose } from '../../../../ai/client-vision/headPose.js';
import { BrowserSignals, type SignalEvent } from '../../../../ai/client-signals/browser.js';
import { KeystrokeAnalyzer } from '../../../../ai/client-signals/keystrokes.js';
import { makeRng } from '../scenarios.js';
import type { Clip, LookDirection, SessionScript } from './script.js';

export interface TelemetryEvent {
  eventType: string;
  timestamp: number;
  metadata: Record<string, unknown>;
}

/** Interval between analysed frames (the client analyses about one frame per second). */
export const FRAME_MS = 1000;
/** The simulated screen the exam window sits on. */
const SCREEN = { availWidth: 1440, availHeight: 860 };
/** Sim exams allow copy and paste (the events are recorded either way). */
const COPY_PASTE_BLOCKED = false;

/** Head pose (landmark proxy, see headPose.ts) for each look direction; neutral is yaw 0, pitch 0.45. */
const NEUTRAL: HeadPose = { yaw: 0, pitch: 0.45, iod: 60 };
const POSE: Record<LookDirection, HeadPose> = {
  down: { yaw: 0, pitch: 0.65, iod: 60 },
  up: { yaw: 0, pitch: 0.25, iod: 60 },
  left: { yaw: -0.5, pitch: 0.45, iod: 60 },
  right: { yaw: 0.5, pitch: 0.45, iod: 60 },
};

const end = (c: Clip) => ('ms' in c && c.ms !== null ? c.t + c.ms : c.t);
const covers = (c: Clip, t: number) => 'ms' in c && c.ms !== null && c.t <= t && t <= c.t + c.ms;

/** Deterministic text of a given length for a clipboard label (only its fingerprint is used). */
function clipText(label: string, chars: number): string {
  if (chars <= 0) return '';
  const unit = `${label}|`;
  return unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
}

// ------------------------------------------------------------
// Camera
// ------------------------------------------------------------

interface CameraState {
  faces: number;
  pose: HeadPose | null;
  phoneScore: number;
  luma: number;
}

function cameraState(clips: Clip[], roomLuma: number, t: number): CameraState {
  let hidden = false;
  let others = 0;
  let look: LookDirection | null = null;
  let phone = 0;
  let luma = roomLuma;
  for (const c of clips) {
    if (!covers(c, t)) continue;
    if (c.kind === 'faceHidden') hidden = true;
    else if (c.kind === 'otherPerson') others += c.count;
    else if (c.kind === 'lookAway' && !c.eyesOnly) look = c.direction;
    else if (c.kind === 'phoneInView') phone = Math.max(phone, c.detectorScore);
    else if (c.kind === 'lighting') luma = c.luma;
  }
  const faces = (hidden ? 0 : 1) + others;
  return { faces, pose: faces === 1 ? (look ? POSE[look] : NEUTRAL) : null, phoneScore: phone, luma };
}

function frame(t: number, s: CameraState, baseline: HeadPoseBaseline): FrameObservation {
  const cls = s.pose ? baseline.classify(s.pose) : { away: false, direction: null };
  return { t, faces: s.faces, phoneScore: s.phoneScore, headAway: cls.away, headDirection: cls.direction, luma: s.luma };
}

// ------------------------------------------------------------
// Browser: raw DOM events of one clip
// ------------------------------------------------------------

type Step = { t: number; run: () => SignalEvent[] };

function browserSteps(c: Clip, sig: BrowserSignals, keys: KeystrokeAnalyzer, rng: ReturnType<typeof makeRng>): Step[] {
  switch (c.kind) {
    case 'switchTab': {
      const steps: Step[] = [
        { t: c.t, run: () => sig.blur(c.t, false) },
        { t: c.t, run: () => sig.visibility(c.t, true) },
      ];
      if (c.ms !== null) {
        const back = c.t + c.ms;
        steps.push({ t: back, run: () => sig.visibility(back, false) }, { t: back, run: () => sig.focus(back) });
      }
      return steps;
    }
    case 'switchApp': {
      const steps: Step[] = [{ t: c.t, run: () => sig.blur(c.t, false) }];
      if (c.ms !== null) {
        const back = c.t + c.ms;
        steps.push({ t: back, run: () => sig.focus(back) });
      }
      return steps;
    }
    case 'clipboard':
      return [{ t: c.t, run: () => sig.clipboard(c.t, c.action, clipText(c.clip, c.chars)) }];
    case 'rightClick':
      return [{ t: c.t, run: () => sig.contextMenu(c.t) }];
    case 'shortcut':
      return [{ t: c.t, run: () => sig.keyDown(c.t, c) }];
    case 'exitFullscreen':
      return [{ t: c.t, run: () => sig.fullscreenChange(c.t, false) }];
    case 'resizeWindow':
      return [{
        t: c.t,
        run: () => sig.windowSettled(c.t, {
          innerWidth: Math.round(SCREEN.availWidth * c.widthFraction), innerHeight: Math.round(SCREEN.availHeight * c.heightFraction),
          availWidth: SCREEN.availWidth, availHeight: SCREEN.availHeight,
        }),
      }];
    case 'pageLoad':
      return [{ t: c.t, run: () => sig.displayCheck(c.t, c.extendedDisplay) }];
    case 'cameraStops':
      return [{ t: c.t, run: () => sig.cameraUnavailable(c.t, 'track_ended') }];
    case 'typing': {
      const steps: Step[] = [];
      let t = c.t;
      for (let k = 0; k < c.keys; k++) {
        const key = String.fromCharCode(97 + (k % 26));
        const down = t;
        const up = t + c.dwellMs;
        steps.push({ t: down, run: () => keys.keyDown(down, key) }, { t: up, run: () => keys.keyUp(up, key) });
        const jitter = c.jitterMs ? rng.range(-c.jitterMs, c.jitterMs) : 0;
        t += Math.max(c.dwellMs + 1, Math.round(c.intervalMs + jitter));
      }
      return steps;
    }
    default:
      return [];
  }
}

const sortEvents = (ev: TelemetryEvent[]) =>
  ev.map((e, i) => ({ e, i })).sort((a, b) => a.e.timestamp - b.e.timestamp || a.i - b.i).map((x) => x.e);

// ------------------------------------------------------------
// Live mode: one timeline, like the client
// ------------------------------------------------------------

export function renderSession(script: SessionScript): TelemetryEvent[] {
  const examMs = script.examMs;
  const clips = script.clips;
  const tracker = new EpisodeTracker();
  const baseline = new HeadPoseBaseline();
  const sig = new BrowserSignals({ copyPasteBlocked: COPY_PASTE_BLOCKED });
  const keys = new KeystrokeAnalyzer();
  const rng = makeRng(script.seed);
  const cameraStop = Math.min(...clips.filter((c) => c.kind === 'cameraStops').map((c) => c.t), Infinity);

  // Everything that happens, in time order; at equal times, browser events
  // keep their script order and come before the frame analysed at that time.
  const steps: Array<Step & { order: number }> = [];
  let order = 0;
  for (const c of clips) for (const s of browserSteps(c, sig, keys, rng)) steps.push({ ...s, order: order++ });
  for (let t = 0; t <= examMs; t += FRAME_MS) {
    const ft = t;
    steps.push({
      t: ft,
      order: 1e9 + ft,
      run: () => {
        const out: SignalEvent[] = sig.poll(ft);
        if (ft < cameraStop) out.push(...tracker.observe(frame(ft, cameraState(clips, script.roomLuma, ft), baseline)));
        return out;
      },
    });
  }
  steps.sort((a, b) => a.t - b.t || a.order - b.order);

  const out: TelemetryEvent[] = [];
  for (const s of steps) if (s.t <= examMs) out.push(...s.run());
  out.push(...tracker.flush(Math.min(examMs, cameraStop)), ...sig.flush(examMs));
  return sortEvents(out);
}

// ------------------------------------------------------------
// Replay mode: every clip on its own (legacy sets only)
// ------------------------------------------------------------

const REPLAY_TRACKER: Partial<EpisodeConfig> = { maxEpisodeMs: Infinity, lowLightChunkMs: Infinity, envCheckFrames: 0 };
const CAMERA_KINDS = new Set(['lookAway', 'faceHidden', 'otherPerson', 'phoneInView']);

function calibratedBaseline(): HeadPoseBaseline {
  const b = new HeadPoseBaseline();
  for (let i = 0; i < 5; i++) b.classify(NEUTRAL);
  return b;
}

export function renderReplay(script: SessionScript): TelemetryEvent[] {
  const examMs = script.examMs;
  const out: TelemetryEvent[] = [];
  const lighting = script.clips.filter((c) => c.kind === 'lighting');

  // Lighting on its own timeline: environment check and LOW_LIGHT episodes.
  {
    const tracker = new EpisodeTracker({ maxEpisodeMs: Infinity, lowLightChunkMs: Infinity });
    const baseline = calibratedBaseline();
    for (let t = 0; t <= examMs; t += FRAME_MS) out.push(...tracker.observe(frame(t, cameraState(lighting, script.roomLuma, t), baseline)));
    out.push(...tracker.flush(examMs));
  }

  for (const c of script.clips) {
    if (CAMERA_KINDS.has(c.kind)) {
      // Frames every second from the clip's start, one at its end, one after it.
      const tracker = new EpisodeTracker(REPLAY_TRACKER);
      const baseline = calibratedBaseline();
      const clips = [c, ...lighting];
      const times: number[] = [];
      for (let t = c.t; t < end(c); t += FRAME_MS) times.push(t);
      times.push(end(c), end(c) + FRAME_MS);
      for (const t of times) out.push(...tracker.observe(frame(t, cameraState(clips, script.roomLuma, t), baseline)));
      out.push(...tracker.flush(end(c) + FRAME_MS));
    } else if (c.kind !== 'lighting') {
      const sig = new BrowserSignals({ copyPasteBlocked: COPY_PASTE_BLOCKED });
      const keys = new KeystrokeAnalyzer();
      const steps = browserSteps(c, sig, keys, makeRng(script.seed)).sort((a, b) => a.t - b.t);
      for (const s of steps) out.push(...s.run());
      // resolve a pending focus loss; legacy switches have no return
      out.push(...sig.poll(end(c) + 10_000));
      if ((c.kind === 'switchTab' || c.kind === 'switchApp') && c.ms !== null) out.push(...sig.flush(end(c)));
    }
  }
  return sortEvents(out);
}
