// ============================================
// SIEGE — Head pose from 68-point face landmarks
// ============================================
// Cheap, model-free head-pose proxy used by the proctoring
// loop. Uses the iBUG-68 landmark layout returned by
// face-api.js (faceLandmark68Net):
//   36-41 left eye, 42-47 right eye, 30 nose tip, 8 chin.
//
//   yaw   = horizontal offset of the nose tip from the eye
//           midpoint, in inter-ocular distances (IOD)
//   pitch = vertical nose-tip offset below the eye line,
//           relative to the eye-to-chin distance
//
// Absolute values depend on face shape and camera angle, so
// the tracker compares against a per-candidate baseline
// (median of the first frames) instead of fixed thresholds.
// ============================================

export interface Point {
  x: number;
  y: number;
}

export interface HeadPose {
  yaw: number;
  pitch: number;
  /** Inter-ocular distance in pixels (face size proxy). */
  iod: number;
}

const mean = (pts: Point[]): Point => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});

/**
 * Estimate head pose from 68 landmark positions. Returns null for
 * degenerate input (wrong landmark count, collapsed eyes).
 */
export function estimateHeadPose(landmarks: Point[]): HeadPose | null {
  if (!landmarks || landmarks.length < 68) return null;
  const leftEye = mean(landmarks.slice(36, 42));
  const rightEye = mean(landmarks.slice(42, 48));
  const noseTip = landmarks[30];
  const chin = landmarks[8];

  const iod = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
  if (iod < 1e-3) return null;
  const eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };

  // Rotate into the eye-line frame so head roll does not look like yaw
  const angle = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x);
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  const rot = (p: Point) => ({
    x: (p.x - eyeMid.x) * cos - (p.y - eyeMid.y) * sin,
    y: (p.x - eyeMid.x) * sin + (p.y - eyeMid.y) * cos,
  });
  const n = rot(noseTip);
  const c = rot(chin);
  const faceHeight = Math.max(c.y, 1e-3);

  return {
    yaw: n.x / iod,
    pitch: n.y / faceHeight,
    iod,
  };
}

/** Coarse direction of a head turn relative to the candidate's own baseline. */
export type HeadDirection = 'down' | 'up' | 'side';

export interface PoseClassification {
  away: boolean;
  /** Set when `away`: the dominant axis of the deviation, normalised by its threshold. */
  direction: HeadDirection | null;
}

/**
 * Tracks a per-candidate neutral pose (median of the first `calibrationFrames`
 * frontal-ish frames) and reports whether the head is turned away from it,
 * and in which direction.
 *
 * Direction: pitch (nose tip below the eye line, relative to face height)
 * grows when the head tilts down and shrinks when it tilts up; yaw is a
 * sideways turn. The axis with the larger deviation, measured in units of its
 * own threshold, decides. This is a landmark-geometry proxy, not gaze
 * tracking: eye-only glances do not move the head and are not seen.
 */
export class HeadPoseBaseline {
  private yaws: number[] = [];
  private pitches: number[] = [];
  private baseline: { yaw: number; pitch: number } | null = null;

  constructor(
    private readonly calibrationFrames = 5,
    private readonly yawThreshold = 0.3,
    private readonly pitchThreshold = 0.12
  ) {}

  get calibrated(): boolean {
    return this.baseline !== null;
  }

  /** Returns true when the pose deviates from the baseline beyond the thresholds. */
  isAway(pose: HeadPose): boolean {
    return this.classify(pose).away;
  }

  /** Away or not, and the direction of the turn. */
  classify(pose: HeadPose): PoseClassification {
    if (!this.baseline) {
      // only calibrate on roughly frontal frames
      if (Math.abs(pose.yaw) < 0.25) {
        this.yaws.push(pose.yaw);
        this.pitches.push(pose.pitch);
      }
      if (this.yaws.length >= this.calibrationFrames) {
        const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
        this.baseline = { yaw: med(this.yaws), pitch: med(this.pitches) };
      }
      const away = Math.abs(pose.yaw) > this.yawThreshold + 0.1; // conservative until calibrated
      return { away, direction: away ? 'side' : null };
    }
    const dy = pose.yaw - this.baseline.yaw;
    const dp = pose.pitch - this.baseline.pitch;
    const away = Math.abs(dy) > this.yawThreshold || Math.abs(dp) > this.pitchThreshold;
    if (!away) return { away, direction: null };
    const pitchDominant = Math.abs(dp) / this.pitchThreshold >= Math.abs(dy) / this.yawThreshold;
    return { away, direction: pitchDominant ? (dp > 0 ? 'down' : 'up') : 'side' };
  }
}
