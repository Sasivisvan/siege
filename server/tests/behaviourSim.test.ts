import { SessionScript } from '../src/sim/behaviour/script.js';
import { renderSession } from '../src/sim/behaviour/render.js';
import { replayLegacy, legacyToScript } from '../src/sim/behaviour/legacy.js';
import { generateSession, makeRng, HONEST_PROFILES, SUSPICIOUS_PROFILES } from '../src/sim/scenarios.js';
import { generateHeldoutSessions } from '../src/sim/heldout.js';
import { ACCEPTED_EVENT_TYPES } from '../../ai/risk-engine/index.js';
import { defineSet } from '../src/sim/behaviour/sets.js';
import { SETS } from '../src/sim/sets/index.js';

const of = (ev: Array<{ eventType: string }>, type: string) => ev.filter((e) => e.eventType === type) as any[];

describe('raw-behaviour simulator, live mode (same derivation code as the client)', () => {
  const session = (build: (s: SessionScript) => void, examMinutes = 10) => {
    const s = new SessionScript({ examMinutes, seed: 3 });
    build(s);
    return renderSession(s);
  };

  it('an uneventful session produces only the environment check', () => {
    const ev = session(() => undefined);
    expect(ev).toEqual([{ eventType: 'ENV_CHECK', timestamp: 4000, metadata: { meanLuma: 120, lowLight: false, frames: 5 } }]);
  });

  it('turns head turns into HEAD_AWAY episodes with a direction, quantised to the frame interval', () => {
    const ev = session((s) => {
      s.lookAway({ at: 60, seconds: 6, direction: 'down' });
      s.lookAway({ at: 120.4, seconds: 10, direction: 'up' });
      s.lookAway({ at: 200, seconds: 8, direction: 'right' });
      s.lookAway({ at: 300, seconds: 8, direction: 'left', eyesOnly: true });
      s.lookAway({ at: 400.5, seconds: 2.5, direction: 'down' });
    });
    expect(of(ev, 'HEAD_AWAY').map((e) => [e.timestamp, e.metadata.durationMs, e.metadata.direction])).toEqual([
      [60_000, 6000, 'down'], [121_000, 9000, 'up'], [200_000, 8000, 'side'],
    ]);
  });

  it('merges overlapping behaviour on one timeline', () => {
    const ev = session((s) => {
      s.faceHidden({ at: 100, seconds: 10 });
      s.faceHidden({ at: 105, seconds: 10 });
    });
    expect(of(ev, 'FACE_MISSING').map((e) => e.metadata.durationMs)).toEqual([15_000]);
  });

  it('a second person and a phone in view', () => {
    const ev = session((s) => {
      s.otherPerson({ at: 30, seconds: 4 });
      s.phoneInView({ at: 90, seconds: 5, detectorScore: 0.8 });
      s.phoneInView({ at: 200, seconds: 5, detectorScore: 0 });
    });
    expect(of(ev, 'MULTIPLE_FACES')).toEqual([{ eventType: 'MULTIPLE_FACES', timestamp: 30_000, metadata: { durationMs: 4000, maxFaces: 2, lowLight: false } }]);
    expect(of(ev, 'PHONE_DETECTED')).toEqual([{ eventType: 'PHONE_DETECTED', timestamp: 91_000, metadata: { confidence: 0.8, frames: 2, lowLight: false } }]);
  });

  it('a dark room: environment check, LOW_LIGHT episodes, camera evidence marked low light', () => {
    const ev = session((s) => {
      s.room({ luma: 35 });
      s.faceHidden({ at: 100, seconds: 12 });
    });
    expect(of(ev, 'ENV_CHECK')[0].metadata).toEqual({ meanLuma: 35, lowLight: true, frames: 5 });
    expect(of(ev, 'LOW_LIGHT').reduce((a, e) => a + e.metadata.durationMs, 0)).toBe(600_000);
    expect(of(ev, 'FACE_MISSING')[0].metadata).toMatchObject({ durationMs: 12_000, lowLight: true });
  });

  it('a lamp switched off for a while', () => {
    const ev = session((s) => s.lighting({ at: 100, seconds: 30, luma: 20 }));
    expect(of(ev, 'LOW_LIGHT')).toEqual([{ eventType: 'LOW_LIGHT', timestamp: 100_000, metadata: { durationMs: 30_000, meanLuma: 20 } }]);
  });

  it('tab and window switches, with return times', () => {
    const ev = session((s) => {
      s.switchTab({ at: 50, seconds: 20 });
      s.switchApp({ at: 200, seconds: 3 });
    });
    expect(of(ev, 'TAB_SWITCH').map((e) => [e.timestamp, e.metadata.type])).toEqual([[50_000, 'visibility'], [200_000, 'blur']]);
    expect(of(ev, 'FOCUS_RETURNED').map((e) => [e.timestamp, e.metadata.awayMs])).toEqual([[70_000, 20_000], [203_000, 3000]]);
  });

  it('pastes of exam text vs outside text', () => {
    const ev = session((s) => {
      s.copy({ at: 10, chars: 120, clip: 'myFunction' });
      s.paste({ at: 20, clip: 'myFunction' });
      s.paste({ at: 30, chars: 400 });
    });
    expect(of(ev, 'COPY_PASTE').map((e) => e.metadata)).toEqual([
      { action: 'copy', blocked: false, textLength: 120 },
      { action: 'paste', blocked: false, textLength: 120, fromExam: true },
      { action: 'paste', blocked: false, textLength: 400, fromExam: false },
    ]);
  });

  it('shortcuts, right-clicks, fullscreen, window size, displays, camera', () => {
    const ev = session((s) => {
      s.pressShortcut({ at: 1, key: 'Ctrl+Shift+I' });
      s.pressShortcut({ at: 2, key: 'Ctrl+C' });
      s.rightClick({ at: 3 });
      s.exitFullscreen({ at: 4 });
      s.resizeWindow({ at: 5, widthFraction: 0.5, heightFraction: 1 });
      s.pageLoad({ at: 0, extendedDisplay: true });
      s.cameraStops({ at: 300 });
      s.faceHidden({ at: 400, seconds: 30 });
    });
    expect(of(ev, 'SHORTCUT_BLOCKED').map((e) => e.metadata.key)).toEqual(['mod+shift+i']);
    expect(of(ev, 'CONTEXT_MENU')).toHaveLength(1);
    expect(of(ev, 'FULLSCREEN_EXIT')).toHaveLength(1);
    expect(of(ev, 'WINDOW_RESIZE')).toHaveLength(1);
    expect(of(ev, 'MULTI_SCREEN')).toHaveLength(1);
    expect(of(ev, 'CAMERA_UNAVAILABLE')).toHaveLength(1);
    expect(of(ev, 'FACE_MISSING')).toHaveLength(0); // no frames after the camera stopped
  });

  it('auto-typed input vs human typing', () => {
    const robot = session((s) => s.type({ at: 10, keys: 40, intervalMs: 80, jitterMs: 2, dwellMs: 30 }));
    expect(of(robot, 'KEYSTROKE_ANOMALY').length).toBeGreaterThan(0);
    const human = session((s) => s.type({ at: 10, keys: 200, intervalMs: 190, jitterMs: 80 }));
    expect(of(human, 'KEYSTROKE_ANOMALY')).toHaveLength(0);
  });

  it('rejects times outside the exam', () => {
    const s = new SessionScript({ examMinutes: 1 });
    expect(() => s.lookAway({ at: 61, seconds: 3, direction: 'down' })).toThrow();
    expect(() => s.faceHidden({ at: 5, seconds: 0 })).toThrow();
  });

  it('only emits event types the API accepts', () => {
    const ev = session((s) => {
      s.room({ luma: 30 });
      s.switchTab({ at: 5, seconds: 5 });
      s.paste({ at: 6, chars: 10 });
      s.lookAway({ at: 20, seconds: 5, direction: 'down' });
    });
    for (const e of ev) expect(ACCEPTED_EVENT_TYPES).toContain(e.eventType);
  });
});

describe('legacy sets replayed through the simulator', () => {
  it('reproduce every scored legacy event of the tuning set and held-out set v1', () => {
    const rng = makeRng(7);
    let n = 0;
    for (const p of [...HONEST_PROFILES, ...SUSPICIOUS_PROFILES]) {
      for (let i = 0; i < 30; i++) {
        replayLegacy(generateSession(p, rng, 0, 45), 45, `${p} #${i}`); // throws on any difference
        n++;
      }
    }
    for (const s of generateHeldoutSessions(0)) {
      replayLegacy(s.events, s.examMinutes, s.variant);
      n++;
    }
    expect(n).toBe(720);
  });

  it('translates low-light legacy sessions into a dark room', () => {
    const script = legacyToScript([{ eventType: 'FACE_MISSING', timestamp: 1000, metadata: { durationMs: 6000, reason: 'low_light' } }], 45);
    expect(script.roomLuma).toBeLessThan(60);
  });
});

describe('scenario sets', () => {
  const example = () =>
    defineSet({
      name: 'example', title: 'Example', writtenBy: 'test', writtenOn: '2026-12-10', authorKnowledge: 'n/a',
      baseSeed: 99, sessionsPerBehaviour: 3, examMinutes: [20, 40],
      behaviours: [
        { name: 'calm', honest: true, description: 'looks up once', script: (s, rng) => s.lookAway({ at: rng.range(60, 600), seconds: 8, direction: 'up' }) },
        { name: 'tabber', honest: false, description: 'one tab switch', script: (s, rng) => s.switchTab({ at: rng.range(60, 600), seconds: 30 }) },
      ],
    });

  it('defineSet renders sessions deterministically from seeds', () => {
    const a = example().sessions();
    expect(a).toHaveLength(6);
    expect(example().sessions()).toEqual(a);
    expect(a.filter((s: any) => s.group === 'tabber').every((s: any) => s.events.some((e: any) => e.eventType === 'TAB_SWITCH'))).toBe(true);
    for (const s of a) expect(s.examMinutes).toBeGreaterThanOrEqual(20);
  });

  it('rejects malformed sets', () => {
    const base = { name: 'x', title: 'x', writtenBy: 't', writtenOn: 'd', authorKnowledge: '', baseSeed: 1, sessionsPerBehaviour: 1, examMinutes: [10, 10] as [number, number] };
    const b = (name: string, honest: boolean) => ({ name, honest, description: '', script: () => undefined });
    expect(() => defineSet({ ...base, examMinutes: [10, 10], behaviours: [b('a', true)] })).toThrow();
    expect(() => defineSet({ ...base, behaviours: [b('a', true), b('a', false)] })).toThrow();
    expect(() => defineSet({ ...base, behaviours: [b('Bad Name', true), b('c', false)] })).toThrow();
  });

  it('registers the tuning set, held-out set v1 and the blind held-out set with their status', () => {
    expect(SETS.map((s) => [s.name, s.status])).toEqual([['tuning', 'tuning'], ['heldout_v1', 'seen'], ['heldout_blind', 'blind']]);
  });
});
