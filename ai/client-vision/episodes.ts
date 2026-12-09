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

export interface FrameObservation {
  /** Frame timestamp in ms. */
  t: number;
  faces: number;
  /** Highest phone-detection score in this frame (0 if none). */
  phoneScore: number;
  /** Head turned away from the candidate's baseline (only meaningful with 1 face). */
  headAway: boolean;
}

export interface EpisodeEvent {
  eventType: 'FACE_MISSING' | 'MULTIPLE_FACES' | 'HEAD_AWAY' | 'PHONE_DETECTED';
  timestamp: number;
  metadata: Record<string, unknown>;
}

export interface EpisodeConfig {
  faceMissingMs: number;
  multipleFacesMs: number;
  headAwayMs: number;
  /** Phone must be seen in this many of the last `phoneWindow` frames. */
  phoneHits: number;
  phoneWindow: number;
  phoneMinScore: number;
  /** Minimum gap between two PHONE_DETECTED events. */
  phoneCooldownMs: number;
  /** Long episodes are reported in chunks of at most this length. */
  maxEpisodeMs: number;
}

export const DEFAULT_EPISODE_CONFIG: EpisodeConfig = {
  faceMissingMs: 5_000,
  multipleFacesMs: 2_000,
  headAwayMs: 3_000,
  phoneHits: 2,
  phoneWindow: 3,
  phoneMinScore: 0.5,
  phoneCooldownMs: 30_000,
  maxEpisodeMs: 60_000,
};

type Condition = 'FACE_MISSING' | 'MULTIPLE_FACES' | 'HEAD_AWAY';

export class EpisodeTracker {
  private readonly cfg: EpisodeConfig;
  private since: Partial<Record<Condition, number>> = {};
  private lastSeen: Partial<Record<Condition, number>> = {};
  private extra: Partial<Record<Condition, Record<string, unknown>>> = {};
  private phoneFrames: number[] = [];
  private lastPhoneAt = -Infinity;

  constructor(config: Partial<EpisodeConfig> = {}) {
    this.cfg = { ...DEFAULT_EPISODE_CONFIG, ...config };
  }

  private minMs(c: Condition): number {
    return c === 'FACE_MISSING' ? this.cfg.faceMissingMs : c === 'MULTIPLE_FACES' ? this.cfg.multipleFacesMs : this.cfg.headAwayMs;
  }

  /** Close an episode; emit it if it lasted long enough. */
  private close(c: Condition, end: number, out: EpisodeEvent[]) {
    const start = this.since[c];
    if (start === undefined) return;
    const durationMs = end - start;
    if (durationMs >= this.minMs(c)) {
      out.push({ eventType: c, timestamp: start, metadata: { durationMs, ...(this.extra[c] ?? {}) } });
    }
    delete this.since[c];
    delete this.lastSeen[c];
    delete this.extra[c];
  }

  private track(c: Condition, active: boolean, t: number, out: EpisodeEvent[], extra?: Record<string, unknown>) {
    if (active) {
      if (this.since[c] === undefined) this.since[c] = t;
      this.lastSeen[c] = t;
      if (extra) this.extra[c] = { ...(this.extra[c] ?? {}), ...extra };
      // chunk very long episodes so the reviewer sees them before the exam ends
      if (t - (this.since[c] as number) >= this.cfg.maxEpisodeMs) {
        this.close(c, t, out);
        this.since[c] = t;
        this.lastSeen[c] = t;
      }
    } else if (this.since[c] !== undefined) {
      this.close(c, this.lastSeen[c] ?? t, out);
    }
  }

  /** Feed one frame; returns the events completed by it. */
  observe(f: FrameObservation): EpisodeEvent[] {
    const out: EpisodeEvent[] = [];
    this.track('FACE_MISSING', f.faces === 0, f.t, out);
    this.track('MULTIPLE_FACES', f.faces >= 2, f.t, out, f.faces >= 2 ? { maxFaces: Math.max(f.faces, Number(this.extra.MULTIPLE_FACES?.maxFaces ?? 0)) } : undefined);
    this.track('HEAD_AWAY', f.faces === 1 && f.headAway, f.t, out);

    // Phone: k-of-n frames above the score threshold, then a cooldown
    this.phoneFrames.push(f.phoneScore);
    if (this.phoneFrames.length > this.cfg.phoneWindow) this.phoneFrames.shift();
    const hits = this.phoneFrames.filter((s) => s >= this.cfg.phoneMinScore);
    if (hits.length >= this.cfg.phoneHits && f.t - this.lastPhoneAt >= this.cfg.phoneCooldownMs) {
      this.lastPhoneAt = f.t;
      out.push({ eventType: 'PHONE_DETECTED', timestamp: f.t, metadata: { confidence: Math.round(Math.max(...hits) * 100) / 100, frames: hits.length } });
    }
    return out;
  }

  /** Close all open episodes (call when the exam ends). */
  flush(t: number): EpisodeEvent[] {
    const out: EpisodeEvent[] = [];
    (['FACE_MISSING', 'MULTIPLE_FACES', 'HEAD_AWAY'] as Condition[]).forEach((c) => this.close(c, Math.max(t, this.lastSeen[c] ?? t), out));
    return out;
  }
}
