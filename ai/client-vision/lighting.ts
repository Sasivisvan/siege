// ============================================
// SIEGE — Frame brightness and the environment check
// ============================================
// The face and landmark detectors fail in dark frames: the
// face drops out and head pose gets noisy. A face that is
// "missing" in a dark room is weak evidence that the
// candidate left. The client measures the mean brightness
// (luma) of each analysed frame so that:
//
//  - the first frames of the exam are an environment check:
//    if the image is too dark the candidate is told to turn
//    on a light, and the check result is reported;
//  - sustained low light is reported as LOW_LIGHT episodes,
//    and camera episodes recorded in low light carry
//    `lowLight: true`, so the server can mark the session's
//    camera evidence as degraded instead of scoring it.
//
// The threshold is a starting value, not calibrated on real
// webcams (auto exposure varies a lot between cameras).
// ============================================

/** Mean frame luma (0-255) below which a frame counts as low light. */
export const LOW_LIGHT_LUMA = 60;

/** Frames used by the environment check at the start of the exam. */
export const ENV_CHECK_FRAMES = 5;

/**
 * Mean luma (ITU-R BT.601) of an RGBA pixel buffer, e.g. from
 * `ctx.getImageData()` on a small downscaled copy of the frame.
 * `step` samples every n-th pixel.
 */
export function meanLuma(rgba: ArrayLike<number>, step = 1): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 2 < rgba.length; i += 4 * step) {
    sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    n++;
  }
  return n ? sum / n : 0;
}

export const isLowLight = (luma: number | undefined): boolean => luma !== undefined && luma < LOW_LIGHT_LUMA;

export interface EnvironmentCheckResult {
  meanLuma: number;
  lowLight: boolean;
  frames: number;
}

/** Result of the environment check over the first frames' luma values. */
export function environmentCheck(lumas: number[]): EnvironmentCheckResult {
  const m = lumas.reduce((a, b) => a + b, 0) / Math.max(1, lumas.length);
  return { meanLuma: Math.round(m), lowLight: m < LOW_LIGHT_LUMA, frames: lumas.length };
}
