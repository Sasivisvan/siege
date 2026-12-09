// ============================================
// SIEGE — Raw candidate behaviour scripts
// ============================================
// A SessionScript describes what a candidate and their
// environment DO during an exam, on a timeline in seconds:
// where they look and for how long, who else is in view,
// how bright the room is, which tabs and windows they switch
// to, what they copy and paste, which keys they press.
//
// It says nothing about telemetry events, weights or scores.
// render.ts turns a script into camera frames and browser
// events and runs them through the same derivation code the
// exam client runs (ai/client-vision, ai/client-signals) to
// get the telemetry the server receives.
//
// What the simulated camera "sees" is what the in-browser
// detectors would report: a face count, a head pose, a phone
// detector score and the frame brightness. Detector failures
// (e.g. the face detector losing a face in a dark room) are
// not added for you: script them explicitly.
// ============================================

export type LookDirection = 'down' | 'up' | 'left' | 'right';

/** Time of an action, in seconds from the start of the exam. */
interface At {
  at: number;
}

/** Something that lasts: start and duration in seconds. */
interface Span extends At {
  seconds: number;
}

export type Clip =
  | { kind: 'lookAway'; t: number; ms: number; direction: LookDirection; eyesOnly: boolean }
  | { kind: 'faceHidden'; t: number; ms: number }
  | { kind: 'otherPerson'; t: number; ms: number; count: number }
  | { kind: 'phoneInView'; t: number; ms: number; detectorScore: number }
  | { kind: 'lighting'; t: number; ms: number; luma: number }
  | { kind: 'cameraStops'; t: number }
  | { kind: 'switchTab'; t: number; ms: number | null }
  | { kind: 'switchApp'; t: number; ms: number | null }
  | { kind: 'clipboard'; t: number; action: 'copy' | 'cut' | 'paste'; chars: number; clip: string }
  | { kind: 'rightClick'; t: number }
  | { kind: 'shortcut'; t: number; key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }
  | { kind: 'exitFullscreen'; t: number }
  | { kind: 'resizeWindow'; t: number; widthFraction: number; heightFraction: number }
  | { kind: 'pageLoad'; t: number; extendedDisplay: boolean }
  | { kind: 'typing'; t: number; keys: number; intervalMs: number; jitterMs: number; dwellMs: number };

export interface SessionOptions {
  examMinutes: number;
  /** Seed for the small random details the renderer adds (typing jitter). */
  seed?: number;
}

/** Brightness (0-255 mean luma of the webcam frame) of an ordinary lit room. */
export const DEFAULT_ROOM_LUMA = 120;

const ms = (sec: number) => Math.round(sec * 1000);

export class SessionScript {
  readonly examMinutes: number;
  readonly seed: number;
  roomLuma = DEFAULT_ROOM_LUMA;
  readonly clips: Clip[] = [];
  /** Internal: legacy replay turns the exam-window check off (legacy events can start before 0 s). */
  strict = true;
  private clipLabels = 0;

  constructor(opts: SessionOptions) {
    if (!(opts.examMinutes > 0)) throw new Error('examMinutes must be > 0');
    this.examMinutes = opts.examMinutes;
    this.seed = opts.seed ?? 1;
  }

  /** Length of the exam in seconds. */
  get examSeconds(): number {
    return this.examMinutes * 60;
  }

  get examMs(): number {
    return this.examMinutes * 60_000;
  }

  private check(at: number, seconds?: number) {
    if (!Number.isFinite(at)) throw new Error(`at must be a number (got ${at})`);
    if (this.strict && (at < 0 || at > this.examSeconds)) throw new Error(`at=${at}s is outside the exam (0-${this.examSeconds}s)`);
    if (seconds !== undefined && !(seconds > 0)) throw new Error(`seconds must be > 0 (got ${seconds})`);
  }

  private add(c: Clip) {
    this.clips.push(c);
    return this;
  }

  // ---------------- camera: person and room ----------------

  /** Mean brightness of the camera image for the whole exam (0 black - 255 white). */
  room(o: { luma: number }) {
    this.roomLuma = o.luma;
    return this;
  }

  /** Brightness changes for a period (a lamp switched off, a cloud, a screen-lit face). */
  lighting(o: Span & { luma: number }) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'lighting', t: ms(o.at), ms: ms(o.seconds), luma: o.luma });
  }

  /**
   * The candidate turns their head away from the screen. `eyesOnly`: the eyes
   * move but the head stays still (the client estimates head pose, not gaze).
   */
  lookAway(o: Span & { direction: LookDirection; eyesOnly?: boolean }) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'lookAway', t: ms(o.at), ms: ms(o.seconds), direction: o.direction, eyesOnly: !!o.eyesOnly });
  }

  /**
   * The camera sees no face of the candidate: they left the seat, leaned out of
   * frame, covered the camera, or the face detector lost them (e.g. in the dark).
   */
  faceHidden(o: Span) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'faceHidden', t: ms(o.at), ms: ms(o.seconds) });
  }

  /** `count` other people (default 1) are visible to the camera. */
  otherPerson(o: Span & { count?: number }) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'otherPerson', t: ms(o.at), ms: ms(o.seconds), count: o.count ?? 1 });
  }

  /**
   * A phone is in the camera's view. `detectorScore` is what the phone detector
   * (COCO-SSD) outputs for it in each frame, 0-1: about 0.7-0.9 for a phone held
   * up in good light, 0.3-0.6 when partly hidden or in poor light, 0 when the
   * detector misses it.
   */
  phoneInView(o: Span & { detectorScore: number }) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'phoneInView', t: ms(o.at), ms: ms(o.seconds), detectorScore: o.detectorScore });
  }

  /** The camera stops delivering frames (unplugged, permission revoked, another app took it). */
  cameraStops(o: At) {
    this.check(o.at);
    return this.add({ kind: 'cameraStops', t: ms(o.at) });
  }

  // ---------------- browser and keyboard ----------------

  /** Another browser tab is shown: the exam page is hidden for `seconds`. */
  switchTab(o: Span) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'switchTab', t: ms(o.at), ms: ms(o.seconds) });
  }

  /**
   * Keyboard focus leaves the exam but the page stays visible: another window
   * or app in front, an OS notification or dialog taking focus, a click on a
   * second screen.
   */
  switchApp(o: Span) {
    this.check(o.at, o.seconds);
    return this.add({ kind: 'switchApp', t: ms(o.at), ms: ms(o.seconds) });
  }

  private label(clip?: string) {
    return clip ?? `__clip${++this.clipLabels}`;
  }

  /** Copies `chars` characters of exam text. `clip` names the copied content so a later paste can refer to it. */
  copy(o: At & { chars: number; clip?: string }) {
    this.check(o.at);
    return this.add({ kind: 'clipboard', t: ms(o.at), action: 'copy', chars: o.chars, clip: this.label(o.clip) });
  }

  /** Cuts `chars` characters of exam text (see copy). */
  cut(o: At & { chars: number; clip?: string }) {
    this.check(o.at);
    return this.add({ kind: 'clipboard', t: ms(o.at), action: 'cut', chars: o.chars, clip: this.label(o.clip) });
  }

  /**
   * Pastes into the exam. With `clip` naming an earlier copy or cut in this
   * session, the pasted text is that exam text (`chars` defaults to its
   * length); without `clip`, it is text from outside the exam.
   */
  paste(o: At & { chars?: number; clip?: string }) {
    this.check(o.at);
    let chars = o.chars;
    if (chars === undefined && o.clip) {
      const src = this.clips.find((c) => c.kind === 'clipboard' && c.action !== 'paste' && c.clip === o.clip);
      if (src && src.kind === 'clipboard') chars = src.chars;
    }
    if (chars === undefined) throw new Error('paste needs chars (or a clip copied earlier)');
    return this.add({ kind: 'clipboard', t: ms(o.at), action: 'paste', chars, clip: this.label(o.clip) });
  }

  /** Right-click (opens the context menu, which the exam blocks). */
  rightClick(o: At) {
    this.check(o.at);
    return this.add({ kind: 'rightClick', t: ms(o.at) });
  }

  /**
   * Presses a key combination, e.g. 'F12', 'Ctrl+Shift+I', 'Cmd+Alt+I',
   * 'Ctrl+P', 'Ctrl+U', 'Ctrl+S', 'Ctrl+F'.
   */
  pressShortcut(o: At & { key: string }) {
    this.check(o.at);
    const parts = o.key.split('+').map((p) => p.trim());
    const key = parts[parts.length - 1];
    const mods = parts.slice(0, -1).map((m) => m.toLowerCase());
    return this.add({
      kind: 'shortcut', t: ms(o.at), key: key.length === 1 ? key.toLowerCase() : key,
      ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('cmd') || mods.includes('meta'),
      shiftKey: mods.includes('shift'), altKey: mods.includes('alt') || mods.includes('option'),
    });
  }

  /** Leaves fullscreen (Esc, or a system dialog forcing it). */
  exitFullscreen(o: At) {
    this.check(o.at);
    return this.add({ kind: 'exitFullscreen', t: ms(o.at) });
  }

  /** The browser window is resized to this fraction of the screen (1, 1 = maximised again). */
  resizeWindow(o: At & { widthFraction: number; heightFraction: number }) {
    this.check(o.at);
    return this.add({ kind: 'resizeWindow', t: ms(o.at), widthFraction: o.widthFraction, heightFraction: o.heightFraction });
  }

  /**
   * The exam page loads (or reloads) and the browser reports whether the
   * desktop spans more than one display (an extended second monitor).
   */
  pageLoad(o: At & { extendedDisplay: boolean }) {
    this.check(o.at);
    return this.add({ kind: 'pageLoad', t: ms(o.at), extendedDisplay: o.extendedDisplay });
  }

  /**
   * Types `keys` characters, one every `intervalMs` on average with a random
   * spread of `jitterMs` (people: roughly 100-300 ms apart with 30-100 ms of
   * spread; auto-typers and injected input: very regular), each key held `dwellMs`.
   */
  type(o: At & { keys: number; intervalMs: number; jitterMs?: number; dwellMs?: number }) {
    this.check(o.at);
    return this.add({ kind: 'typing', t: ms(o.at), keys: o.keys, intervalMs: o.intervalMs, jitterMs: o.jitterMs ?? 0, dwellMs: o.dwellMs ?? 60 });
  }

  /** Internal: a tab / app switch whose return time is unknown (legacy replay only). */
  addUnreturnedSwitch(kind: 'switchTab' | 'switchApp', tMs: number) {
    return this.add({ kind, t: tMs, ms: null });
  }
}
