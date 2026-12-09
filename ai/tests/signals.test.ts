import { describe, it, expect } from 'vitest';
import { EpisodeTracker } from '../client-vision/episodes';
import { estimateHeadPose, HeadPoseBaseline, type Point } from '../client-vision/headPose';
import { meanLuma, environmentCheck, LOW_LIGHT_LUMA } from '../client-vision/lighting';
import { BrowserSignals, blockedShortcut, textFingerprint } from '../client-signals/browser';
import { KeystrokeAnalyzer } from '../client-signals/keystrokes';

// Synthetic 68-point face: eyes at y=100, nose tip at (noseX, noseY), chin at (150, 200)
function face(noseX: number, noseY = 140): Point[] {
  const pts: Point[] = Array.from({ length: 68 }, () => ({ x: 150, y: 150 }));
  for (let i = 36; i < 42; i++) pts[i] = { x: 120, y: 100 };
  for (let i = 42; i < 48; i++) pts[i] = { x: 180, y: 100 };
  pts[30] = { x: noseX, y: noseY };
  pts[8] = { x: 150, y: 200 };
  return pts;
}

describe('head pose direction', () => {
  const calibrated = () => {
    const b = new HeadPoseBaseline(3);
    for (let i = 0; i < 3; i++) b.classify(estimateHeadPose(face(150))!);
    return b;
  };

  it('classifies down, up and sideways turns against the baseline', () => {
    const b = calibrated();
    expect(b.classify(estimateHeadPose(face(150))!)).toEqual({ away: false, direction: null });
    expect(b.classify(estimateHeadPose(face(150, 160))!)).toEqual({ away: true, direction: 'down' });
    expect(b.classify(estimateHeadPose(face(150, 120))!)).toEqual({ away: true, direction: 'up' });
    expect(b.classify(estimateHeadPose(face(175))!)).toEqual({ away: true, direction: 'side' });
    expect(b.classify(estimateHeadPose(face(125))!)).toEqual({ away: true, direction: 'side' });
  });

  it('isAway agrees with classify', () => {
    const b = calibrated();
    expect(b.isAway(estimateHeadPose(face(150, 160))!)).toBe(true);
    expect(b.isAway(estimateHeadPose(face(152))!)).toBe(false);
  });
});

const frame = (t: number, o: Partial<{ faces: number; phoneScore: number; headAway: boolean; headDirection: 'down' | 'up' | 'side' | null; luma: number }> = {}) => ({
  t, faces: 1, phoneScore: 0, headAway: false, ...o,
});

describe('episode metadata from frames', () => {
  it('reports the dominant head direction of an episode', () => {
    const tr = new EpisodeTracker();
    const ev = [
      frame(0), frame(1000, { headAway: true, headDirection: 'down' }), frame(2000, { headAway: true, headDirection: 'down' }),
      frame(3000, { headAway: true, headDirection: 'side' }), frame(4000, { headAway: true, headDirection: 'down' }), frame(5000),
    ].flatMap((f) => tr.observe(f));
    expect(ev).toEqual([{ eventType: 'HEAD_AWAY', timestamp: 1000, metadata: { durationMs: 3000, direction: 'down' } }]);
  });

  it('marks camera episodes recorded in low light and reports LOW_LIGHT episodes', () => {
    const tr = new EpisodeTracker({ envCheckFrames: 0 });
    const frames = [];
    for (let t = 0; t <= 20_000; t += 1000) frames.push(frame(t, { luma: 30, faces: t >= 5000 && t <= 12_000 ? 0 : 1 }));
    frames.push(frame(21_000, { luma: 120 }));
    const ev = frames.flatMap((f) => tr.observe(f));
    const missing = ev.find((e) => e.eventType === 'FACE_MISSING')!;
    expect(missing.metadata).toMatchObject({ durationMs: 7000, lowLight: true });
    const low = ev.find((e) => e.eventType === 'LOW_LIGHT')!;
    expect(low).toMatchObject({ timestamp: 0, metadata: { durationMs: 20_000, meanLuma: 30 } });
  });

  it('does not mark episodes in a lit room, and omits lowLight when brightness is unknown', () => {
    const lit = new EpisodeTracker();
    const ev = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000].map((t) => frame(t, { luma: 120, faces: t > 0 && t < 7000 ? 0 : 1 })).flatMap((f) => lit.observe(f));
    expect(ev.find((e) => e.eventType === 'FACE_MISSING')!.metadata).toEqual({ durationMs: 5000, lowLight: false });
    expect(ev.some((e) => e.eventType === 'LOW_LIGHT')).toBe(false);
    const unknown = new EpisodeTracker();
    const ev2 = [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000].map((t) => frame(t, { faces: t > 0 && t < 7000 ? 0 : 1 })).flatMap((f) => unknown.observe(f));
    expect(ev2[0].metadata).toEqual({ durationMs: 5000 });
  });

  it('runs the environment check on the first frames', () => {
    const tr = new EpisodeTracker();
    const ev = [0, 1000, 2000, 3000, 4000].flatMap((t) => tr.observe(frame(t, { luma: 40 })));
    expect(ev).toEqual([{ eventType: 'ENV_CHECK', timestamp: 4000, metadata: { meanLuma: 40, lowLight: true, frames: 5 } }]);
    expect(tr.environment).toEqual({ meanLuma: 40, lowLight: true, frames: 5 });
    expect(tr.observe(frame(5000, { luma: 40 }))).toEqual([]);
  });

  it('records whether a phone was detected in low light', () => {
    const tr = new EpisodeTracker({ envCheckFrames: 0 });
    const ev = [frame(0, { phoneScore: 0.6, luma: 30 }), frame(1000, { phoneScore: 0.6, luma: 30 })].flatMap((f) => tr.observe(f));
    expect(ev).toEqual([{ eventType: 'PHONE_DETECTED', timestamp: 1000, metadata: { confidence: 0.6, frames: 2, lowLight: true } }]);
  });
});

describe('frame brightness', () => {
  it('computes BT.601 mean luma of RGBA pixels', () => {
    expect(meanLuma([255, 255, 255, 255, 0, 0, 0, 255])).toBeCloseTo(127.5, 5);
    expect(meanLuma([100, 100, 100, 255])).toBeCloseTo(100, 5);
  });

  it('flags a dark environment', () => {
    expect(environmentCheck([20, 30, 40]).lowLight).toBe(true);
    expect(environmentCheck([LOW_LIGHT_LUMA + 50]).lowLight).toBe(false);
  });
});

describe('BrowserSignals', () => {
  it('reports a page-hidden tab switch once, with the away time on return', () => {
    const s = new BrowserSignals();
    const ev = [...s.blur(1000, false), ...s.visibility(1001, true), ...s.visibility(21_000, false), ...s.focus(21_001)];
    expect(ev).toEqual([
      { eventType: 'TAB_SWITCH', timestamp: 1000, metadata: { type: 'visibility' } },
      { eventType: 'FOCUS_RETURNED', timestamp: 21_000, metadata: { awayMs: 20_000, type: 'visibility' } },
    ]);
    expect(s.tabSwitches).toBe(1);
  });

  it('handles visibilitychange before blur too', () => {
    const s = new BrowserSignals();
    const ev = [...s.visibility(1000, true), ...s.blur(1001, true), ...s.poll(3000)];
    expect(ev).toEqual([{ eventType: 'TAB_SWITCH', timestamp: 1000, metadata: { type: 'visibility' } }]);
  });

  it('reports a focus-only loss as blur after the resolve window', () => {
    const s = new BrowserSignals();
    expect(s.blur(1000, false)).toEqual([]);
    expect(s.poll(1500)).toEqual([]);
    expect(s.poll(2000)).toEqual([{ eventType: 'TAB_SWITCH', timestamp: 1000, metadata: { type: 'blur' } }]);
    expect(s.focus(4000)).toEqual([{ eventType: 'FOCUS_RETURNED', timestamp: 4000, metadata: { awayMs: 3000, type: 'blur' } }]);
  });

  it('debounces repeated focus losses', () => {
    const s = new BrowserSignals();
    const ev = [...s.blur(0, false), ...s.focus(200), ...s.blur(600, false), ...s.poll(5000)];
    expect(ev.filter((e) => e.eventType === 'TAB_SWITCH')).toHaveLength(1);
  });

  it('marks pastes of text copied inside the exam', () => {
    const s = new BrowserSignals({ copyPasteBlocked: false });
    s.clipboard(0, 'copy', 'function f() {}');
    expect(s.clipboard(1, 'paste', 'function f() {}')[0].metadata).toEqual({ action: 'paste', blocked: false, textLength: 15, fromExam: true });
    expect(s.clipboard(2, 'paste', 'an answer from the web')[0].metadata).toMatchObject({ fromExam: false, textLength: 22 });
    expect(s.clipboard(3, 'copy', 'abc')[0].metadata).toEqual({ action: 'copy', blocked: false, textLength: 3 });
  });

  it('blocks devtools, print, save and view-source shortcuts only', () => {
    expect(blockedShortcut({ key: 'F12' })).toBe('F12');
    expect(blockedShortcut({ key: 'i', ctrlKey: true, shiftKey: true })).toBe('mod+shift+i');
    expect(blockedShortcut({ key: 'p', metaKey: true })).toBe('mod+p');
    expect(blockedShortcut({ key: 'c', ctrlKey: true })).toBeNull();
    expect(blockedShortcut({ key: 'a' })).toBeNull();
  });

  it('reports a shrunk window once until it is restored', () => {
    const s = new BrowserSignals();
    const g = (w: number) => ({ innerWidth: w, innerHeight: 800, availWidth: 1440, availHeight: 860 });
    expect(s.windowSettled(0, g(700))).toHaveLength(1);
    expect(s.windowSettled(1, g(600))).toHaveLength(0);
    expect(s.windowSettled(2, g(1440))).toHaveLength(0);
    expect(s.windowSettled(3, g(700))).toHaveLength(1);
  });

  it('fingerprints text by length and content', () => {
    expect(textFingerprint('abc')).toBe(textFingerprint('abc'));
    expect(textFingerprint('abc')).not.toBe(textFingerprint('abd'));
  });
});

describe('KeystrokeAnalyzer', () => {
  const typeKeys = (a: KeystrokeAnalyzer, n: number, interval: (k: number) => number, start = 0) => {
    const out = [];
    let t = start;
    for (let k = 0; k < n; k++) {
      const key = String.fromCharCode(97 + (k % 26));
      out.push(...a.keyDown(t, key), ...a.keyUp(t + 30, key));
      t += interval(k);
    }
    return out;
  };

  it('flags a perfectly regular cadence once', () => {
    const ev = typeKeys(new KeystrokeAnalyzer(), 15, () => 80);
    expect(ev).toEqual([{ eventType: 'KEYSTROKE_ANOMALY', timestamp: 14 * 80 + 30, metadata: { reason: 'robotic_cadence', stdDev: 0, meanInterval: 80 } }]);
  });

  it('does not flag human typing', () => {
    const jitter = [0, 90, -60, 40, 120, -80, 30, 70, -40, 150, -20, 60, 10, -70, 100, 50, -30, 80, 20, -50];
    expect(typeKeys(new KeystrokeAnalyzer(), 40, (k) => 180 + jitter[k % jitter.length])).toEqual([]);
  });
});
