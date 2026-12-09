import { describe, it, expect } from 'vitest';
import { EpisodeTracker } from '../client-vision/episodes';
import { estimateHeadPose, HeadPoseBaseline, type Point } from '../client-vision/headPose';

const frame = (t: number, faces = 1, phoneScore = 0, headAway = false) => ({ t, faces, phoneScore, headAway });

function feed(tracker: EpisodeTracker, frames: ReturnType<typeof frame>[]) {
  return frames.flatMap((f) => tracker.observe(f));
}

describe('EpisodeTracker', () => {
  it('ignores a face lost for less than the minimum time', () => {
    const tr = new EpisodeTracker();
    const ev = feed(tr, [frame(0), frame(1000, 0), frame(2000, 0), frame(3000, 0), frame(4000)]);
    expect(ev).toHaveLength(0);
  });

  it('reports one FACE_MISSING episode with its duration', () => {
    const tr = new EpisodeTracker();
    const frames = [frame(0)];
    for (let t = 1000; t <= 9000; t += 1000) frames.push(frame(t, 0));
    frames.push(frame(10_000));
    const ev = feed(tr, frames);
    expect(ev).toHaveLength(1);
    expect(ev[0].eventType).toBe('FACE_MISSING');
    expect(ev[0].metadata.durationMs).toBe(8000);
    expect(ev[0].timestamp).toBe(1000);
  });

  it('reports multiple faces after 2 s and records the max count', () => {
    const tr = new EpisodeTracker();
    const ev = feed(tr, [frame(0, 2), frame(1000, 3), frame(2000, 2), frame(3000, 1)]);
    expect(ev).toEqual([{ eventType: 'MULTIPLE_FACES', timestamp: 0, metadata: { durationMs: 2000, maxFaces: 3 } }]);
  });

  it('needs 2 of 3 frames for a phone and then cools down', () => {
    const tr = new EpisodeTracker();
    expect(feed(tr, [frame(0, 1, 0.9), frame(1000, 1, 0), frame(2000, 1, 0)])).toHaveLength(0); // single-frame blip
    const ev = feed(tr, [frame(3000, 1, 0.7), frame(4000, 1, 0.8)]);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ eventType: 'PHONE_DETECTED', metadata: { confidence: 0.8 } });
    expect(feed(tr, [frame(5000, 1, 0.8), frame(6000, 1, 0.8)])).toHaveLength(0); // cooldown
    expect(feed(tr, [frame(40_000, 1, 0.8), frame(41_000, 1, 0.8)])).toHaveLength(1);
  });

  it('ignores phone detections below the score threshold', () => {
    const tr = new EpisodeTracker();
    expect(feed(tr, [frame(0, 1, 0.3), frame(1000, 1, 0.4), frame(2000, 1, 0.45)])).toHaveLength(0);
  });

  it('chunks very long episodes and flushes open ones', () => {
    const tr = new EpisodeTracker({ maxEpisodeMs: 10_000 });
    const frames = [];
    for (let t = 0; t <= 25_000; t += 1000) frames.push(frame(t, 0));
    const ev = feed(tr, frames);
    expect(ev.map((e) => e.metadata.durationMs)).toEqual([10_000, 10_000]);
    const rest = tr.flush(25_000);
    expect(rest).toHaveLength(1);
    expect(rest[0].metadata.durationMs).toBe(5000);
  });

  it('only counts head-away with exactly one face', () => {
    const tr = new EpisodeTracker();
    const ev = feed(tr, [frame(0, 2, 0, true), frame(1000, 2, 0, true), frame(2000, 2, 0, true), frame(3000, 2, 0, true), frame(4000)]);
    expect(ev.filter((e) => e.eventType === 'HEAD_AWAY')).toHaveLength(0);
  });
});

// Synthetic 68-point face: eyes at y=100, nose tip at (cx, 140), chin at (150, 200)
function face(noseX: number, noseY = 140, roll = 0): Point[] {
  const pts: Point[] = Array.from({ length: 68 }, () => ({ x: 150, y: 150 }));
  for (let i = 36; i < 42; i++) pts[i] = { x: 120, y: 100 };
  for (let i = 42; i < 48; i++) pts[i] = { x: 180, y: 100 };
  pts[30] = { x: noseX, y: noseY };
  pts[8] = { x: 150, y: 200 };
  if (roll) {
    const r = (p: Point) => ({
      x: 150 + (p.x - 150) * Math.cos(roll) - (p.y - 100) * Math.sin(roll),
      y: 100 + (p.x - 150) * Math.sin(roll) + (p.y - 100) * Math.cos(roll),
    });
    return pts.map(r);
  }
  return pts;
}

describe('head pose', () => {
  it('is ~0 yaw for a frontal face and signed for turns', () => {
    expect(estimateHeadPose(face(150))!.yaw).toBeCloseTo(0, 5);
    expect(estimateHeadPose(face(180))!.yaw).toBeCloseTo(0.5, 5);
    expect(estimateHeadPose(face(120))!.yaw).toBeCloseTo(-0.5, 5);
  });

  it('is invariant to head roll', () => {
    expect(estimateHeadPose(face(150, 140, 0.4))!.yaw).toBeCloseTo(0, 5);
  });

  it('rejects degenerate input', () => {
    expect(estimateHeadPose([])).toBeNull();
  });

  it('flags deviation from the calibrated baseline', () => {
    const b = new HeadPoseBaseline(3);
    for (let i = 0; i < 3; i++) b.isAway(estimateHeadPose(face(152))!);
    expect(b.calibrated).toBe(true);
    expect(b.isAway(estimateHeadPose(face(155))!)).toBe(false);
    expect(b.isAway(estimateHeadPose(face(175))!)).toBe(true); // yaw
    expect(b.isAway(estimateHeadPose(face(152, 160))!)).toBe(true); // looking down
  });
});
