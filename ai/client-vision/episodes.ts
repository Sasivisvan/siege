// ============================================
// SIEGE — Debounced proctoring episodes
// ============================================
// Raw per-frame detections are noisy (a blink, a hand in
// front of the face, a low-light frame). The proctoring
// loop feeds one observation per analysed frame into this
// tracker, which only reports a violation when a condition
// holds for a minimum time, and reports it ONCE per episode
// with its duration. The server's risk engine scores those
// durations, so a 3 s glance and a 2 minute absence are
// weighted differently.
// ============================================

import type { HeadDirection } from './headPose';
import { LOW_LIGHT_LUMA, ENV_CHECK_FRAMES, environmentCheck } from './lighting';

export interface FrameObservation {
  /** Frame timestamp in ms. */
  t: number;
  faces: number;
  /** Highest phone-detection score in this frame (0 if none). */
  phoneScore: number;
  /** Head turned away from the candidate's baseline (only meaningful with 1 face). */
  headAway: boolean;
  /** Direction of the head turn when `headAway` (see headPose.ts). */
  headDirection?: HeadDirection | null;
  /** Mean frame luma 0-255 (see lighting.ts); omitted if not measured. */
  luma?: number;
}

export interface EpisodeEvent {
  eventType: 'FACE_MISSING' | 'MULTIPLE_FACES' | 'HEAD_AWAY' | 'PHONE_DETECTED' | 'LOW_LIGHT' | 'ENV_CHECK';
  timestamp: number;
  metadata: Record<string, unknown>;
}

export interface EpisodeConfig {
  faceMissingMs: number;
  multipleFacesMs: number;
  headAwayMs: number;
  /** Sustained low light shorter than this is not reported. */
  lowLightMs: number;
  /** Phone must be seen in this many of the last `phoneWindow` frames. */
  phoneHits: number;
  phoneWindow: number;
  phoneMinScore: number;
  /** Minimum gap between two PHONE_DETECTED events. */
  phoneCooldownMs: number;
  /** Long episodes are reported in chunks of at most this length. */
  maxEpisodeMs: number;
  /** Chunk length for LOW_LIGHT episodes. */
  lowLightChunkMs: number;
  /** Frames (with a luma value) used for the environment check; 0 disables it. */
  envCheckFrames: number;
}

export const DEFAULT_EPISODE_CONFIG: EpisodeConfig = {
  faceMissingMs: 5_000,
  multipleFacesMs: 2_000,
  headAwayMs: 3_000,
  lowLightMs: 10_000,
  phoneHits: 2,
  phoneWindow: 3,
  phoneMinScore: 0.5,
  phoneCooldownMs: 30_000,
  maxEpisodeMs: 60_000,
  lowLightChunkMs: 300_000,
  envCheckFrames: ENV_CHECK_FRAMES,
};

type Condition = 'FACE_MISSING' | 'MULTIPLE_FACES' | 'HEAD_AWAY' | 'LOW_LIGHT';
const CONDITIONS: Condition[] = ['FACE_MISSING', 'MULTIPLE_FACES', 'HEAD_AWAY', 'LOW_LIGHT'];

/** Per-episode frame statistics, turned into metadata when the episode closes. */
interface EpisodeStats {
  frames: number;
  lumaFrames: number;
  lowFrames: number;
  lumaSum: number;
  dirs: Record<HeadDirection, number>;
}

const newStats = (): EpisodeStats => ({ frames: 0, lumaFrames: 0, lowFrames: 0, lumaSum: 0, dirs: { down: 0, side: 0, up: 0 } });

export class EpisodeTracker {
  private readonly cfg: EpisodeConfig;
  private since: Partial<Record<Condition, number>> = {};
  private lastSeen: Partial<Record<Condition, number>> = {};
  private extra: Partial<Record<Condition, Record<string, unknown>>> = {};
  private stats: Partial<Record<Condition, EpisodeStats>> = {};
  private phoneFrames: number[] = [];
  private lastPhoneAt = -Infinity;
  private envLumas: number[] = [];
  private envDone = false;

  constructor(config: Partial<EpisodeConfig> = {}) {
    this.cfg = { ...DEFAULT_EPISODE_CONFIG, ...config };
  }

  private minMs(c: Condition): number {
    if (c === 'FACE_MISSING') return this.cfg.faceMissingMs;
    if (c === 'MULTIPLE_FACES') return this.cfg.multipleFacesMs;
    if (c === 'LOW_LIGHT') return this.cfg.lowLightMs;
    return this.cfg.headAwayMs;
  }

  private chunkMs(c: Condition): number {
    return c === 'LOW_LIGHT' ? this.cfg.lowLightChunkMs : this.cfg.maxEpisodeMs;
  }

  /** Metadata derived from the frames of an episode. */
  private statsMetadata(c: Condition): Record<string, unknown> {
    const st = this.stats[c];
    if (!st) return {};
    const out: Record<string, unknown> = {};
    if (c === 'HEAD_AWAY') {
      const order: HeadDirection[] = ['down', 'side', 'up'];
      const best = order.reduce((a, b) => (st.dirs[b] > st.dirs[a] ? b : a), order[0]);
      if (st.dirs[best] > 0) out.direction = best;
    }
    if (st.lumaFrames > 0) {
      if (c === 'LOW_LIGHT') out.meanLuma = Math.round(st.lumaSum / st.lumaFrames);
      else out.lowLight = st.lowFrames * 2 >= st.lumaFrames;
    }
    return out;
  }

  /** Close an episode; emit it if it lasted long enough. */
  private close(c: Condition, end: number, out: EpisodeEvent[]) {
    const start = this.since[c];
    if (start === undefined) return;
    const durationMs = end - start;
    if (durationMs >= this.minMs(c)) {
      out.push({ eventType: c, timestamp: start, metadata: { durationMs, ...(this.extra[c] ?? {}), ...this.statsMetadata(c) } });
    }
    delete this.since[c];
    delete this.lastSeen[c];
    delete this.extra[c];
    delete this.stats[c];
  }

  private addFrame(c: Condition, f: FrameObservation) {
    const st = (this.stats[c] ??= newStats());
    st.frames++;
    if (f.luma !== undefined) {
      st.lumaFrames++;
      st.lumaSum += f.luma;
      if (f.luma < LOW_LIGHT_LUMA) st.lowFrames++;
    }
    if (c === 'HEAD_AWAY' && f.headDirection) st.dirs[f.headDirection]++;
  }

  private track(c: Condition, active: boolean, f: FrameObservation, out: EpisodeEvent[], extra?: Record<string, unknown>) {
    const t = f.t;
    if (active) {
      if (this.since[c] === undefined) this.since[c] = t;
      this.lastSeen[c] = t;
      if (extra) this.extra[c] = { ...(this.extra[c] ?? {}), ...extra };
      this.addFrame(c, f);
      // chunk very long episodes so the reviewer sees them before the exam ends
      if (t - (this.since[c] as number) >= this.chunkMs(c)) {
        const keepExtra = this.extra[c];
        this.close(c, t, out);
        this.since[c] = t;
        this.lastSeen[c] = t;
        if (keepExtra) this.extra[c] = keepExtra;
        this.addFrame(c, f);
      }
    } else if (this.since[c] !== undefined) {
      this.close(c, this.lastSeen[c] ?? t, out);
    }
  }

  /** Feed one frame; returns the events completed by it. */
  observe(f: FrameObservation): EpisodeEvent[] {
    const out: EpisodeEvent[] = [];
    this.track('FACE_MISSING', f.faces === 0, f, out);
    this.track('MULTIPLE_FACES', f.faces >= 2, f, out, f.faces >= 2 ? { maxFaces: Math.max(f.faces, Number(this.extra.MULTIPLE_FACES?.maxFaces ?? 0)) } : undefined);
    this.track('HEAD_AWAY', f.faces === 1 && f.headAway, f, out);
    this.track('LOW_LIGHT', f.luma !== undefined && f.luma < LOW_LIGHT_LUMA, f, out);

    // Phone: k-of-n frames above the score threshold, then a cooldown
    this.phoneFrames.push(f.phoneScore);
    if (this.phoneFrames.length > this.cfg.phoneWindow) this.phoneFrames.shift();
    const hits = this.phoneFrames.filter((s) => s >= this.cfg.phoneMinScore);
    if (hits.length >= this.cfg.phoneHits && f.t - this.lastPhoneAt >= this.cfg.phoneCooldownMs) {
      this.lastPhoneAt = f.t;
      out.push({
        eventType: 'PHONE_DETECTED',
        timestamp: f.t,
        metadata: {
          confidence: Math.round(Math.max(...hits) * 100) / 100,
          frames: hits.length,
          ...(f.luma !== undefined ? { lowLight: f.luma < LOW_LIGHT_LUMA } : {}),
        },
      });
    }

    // Environment check: brightness of the first frames of the exam
    if (!this.envDone && this.cfg.envCheckFrames > 0 && f.luma !== undefined) {
      this.envLumas.push(f.luma);
      if (this.envLumas.length >= this.cfg.envCheckFrames) {
        this.envDone = true;
        out.push({ eventType: 'ENV_CHECK', timestamp: f.t, metadata: { ...environmentCheck(this.envLumas) } });
      }
    }
    return out;
  }

  /** Result of the environment check, once enough frames were seen. */
  get environment() {
    return this.envDone ? environmentCheck(this.envLumas) : null;
  }

  /** Close all open episodes (call when the exam ends). */
  flush(t: number): EpisodeEvent[] {
    const out: EpisodeEvent[] = [];
    CONDITIONS.forEach((c) => this.close(c, Math.max(t, this.lastSeen[c] ?? t), out));
    return out;
  }
}
