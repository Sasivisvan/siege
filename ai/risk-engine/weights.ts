// ============================================
// SIEGE — Risk Signal Configuration
// ============================================
// One entry per telemetry signal. This file is the single
// source of truth: the server's authoritative scorer and the
// client's preview both import it.
//
// Each signal turns its evidence (an event count, or the
// total seconds an episode lasted) into a contribution:
//
//   contribution = cap * (1 - exp(-evidence / scale))
//
// so the first occurrence matters most, repeated noise
// saturates at `cap`, and no single signal can exceed it.
// Contributions are combined with a noisy-OR (see scorer.ts).
// ============================================

export type EvidenceKind = 'count' | 'duration';

export interface RiskSignal {
  /** Human-readable label for reviewers. */
  label: string;
  /** Category, used to group factors in the dashboard. */
  category: 'vision' | 'browser' | 'behaviour' | 'integrity' | 'environment';
  /** `count` = number of events; `duration` = sum of episode seconds. */
  kind: EvidenceKind;
  /** Maximum contribution of this signal, 0-100. */
  cap: number;
  /** Evidence needed to reach ~63% of the cap (1 - 1/e). */
  scale: number;
  /** Seconds assumed for a duration event that carries no `durationMs`. */
  defaultSeconds?: number;
  /** A hard violation sets the total to 100 regardless of other signals. */
  hard?: boolean;
  /** Phrase used in explanations, e.g. "switched away from the exam". */
  phrase: string;
}

/** Legacy shape kept for callers that only need per-event weights. */
export interface RiskWeight {
  perEvent: number;
  cap: number;
}

export const RISK_SIGNALS: Record<string, RiskSignal> = {
  // --- Vision (in-browser AI proctoring) ---
  FACE_MISSING: {
    label: 'Face not visible', category: 'vision', kind: 'duration',
    cap: 50, scale: 40, defaultSeconds: 10,
    phrase: 'was not visible on camera',
  },
  MULTIPLE_FACES: {
    label: 'Multiple faces', category: 'vision', kind: 'duration',
    cap: 70, scale: 8, defaultSeconds: 5,
    phrase: 'had another person in view',
  },
  HEAD_AWAY: {
    label: 'Looking away', category: 'vision', kind: 'duration',
    cap: 35, scale: 45, defaultSeconds: 3,
    phrase: 'turned their head away from the screen',
  },
  PHONE_DETECTED: {
    label: 'Phone in view', category: 'vision', kind: 'count',
    cap: 70, scale: 1,
    phrase: 'had a phone visible on camera',
  },
  LIVENESS_FAIL: {
    label: 'Liveness check failed', category: 'vision', kind: 'count',
    cap: 40, scale: 1,
    phrase: 'failed a liveness check',
  },
  CAMERA_UNAVAILABLE: {
    label: 'Camera unavailable', category: 'vision', kind: 'count',
    cap: 30, scale: 1,
    phrase: 'had no working camera',
  },

  // --- Browser focus / lockdown ---
  TAB_SWITCH: {
    label: 'Left the exam tab', category: 'browser', kind: 'count',
    cap: 45, scale: 3,
    phrase: 'switched away from the exam',
  },
  FULLSCREEN_EXIT: {
    label: 'Exited fullscreen', category: 'browser', kind: 'count',
    cap: 35, scale: 2,
    phrase: 'exited fullscreen',
  },
  SHORTCUT_BLOCKED: {
    label: 'Blocked shortcut / devtools', category: 'browser', kind: 'count',
    cap: 25, scale: 3,
    phrase: 'tried a blocked shortcut (devtools, print, view-source)',
  },
  CONTEXT_MENU: {
    label: 'Right-click attempts', category: 'browser', kind: 'count',
    cap: 10, scale: 4,
    phrase: 'opened the context menu',
  },
  WINDOW_RESIZE: {
    label: 'Window shrunk', category: 'browser', kind: 'count',
    cap: 20, scale: 2,
    phrase: 'shrank the exam window (possible split screen)',
  },

  // --- Behaviour ---
  COPY_PASTE: {
    label: 'Copy / paste', category: 'behaviour', kind: 'count',
    cap: 40, scale: 2,
    phrase: 'tried to copy or paste',
  },
  KEYSTROKE_ANOMALY: {
    label: 'Keystroke anomaly', category: 'behaviour', kind: 'count',
    cap: 25, scale: 3,
    phrase: 'typed with an unusual rhythm',
  },

  // --- Environment / lockdown (Safe Exam Browser) ---
  SEB_ABSENT: {
    label: 'Not in Safe Exam Browser', category: 'environment', kind: 'count',
    cap: 15, scale: 1,
    phrase: 'took the exam outside Safe Exam Browser',
  },
  MULTI_SCREEN: {
    label: 'Extended display', category: 'environment', kind: 'count',
    cap: 30, scale: 1,
    phrase: 'had a second display attached',
  },

  // --- Integrity of the session itself ---
  HEARTBEAT_TIMEOUT: {
    label: 'Telemetry went silent', category: 'integrity', kind: 'count',
    cap: 30, scale: 1,
    phrase: 'stopped sending heartbeats',
  },
  SEB_INVALID: {
    // Not a hard violation: a stale .seb file (exam edited after download)
    // also produces mismatching keys. The request is refused either way.
    label: 'Invalid SEB keys', category: 'integrity', kind: 'count',
    cap: 60, scale: 1,
    phrase: 'sent Safe Exam Browser keys that did not match this exam',
  },
  API_MANIPULATION: {
    label: 'Tampered telemetry', category: 'integrity', kind: 'count',
    cap: 100, scale: 1, hard: true,
    phrase: 'sent telemetry with an invalid signature',
  },
};

/** Event types that are recorded but never scored. */
export const INFORMATIONAL_EVENTS = new Set(['HEARTBEAT', 'SEB_VERIFIED', 'PERF_SAMPLE']);

/** Every event type the server accepts. */
export const KNOWN_EVENT_TYPES = [
  ...Object.keys(RISK_SIGNALS),
  ...INFORMATIONAL_EVENTS,
];

/**
 * Risk bands. A session at or above FLAG goes to the human review queue.
 * FLAG = 40 was chosen on the scripted evaluation (docs/results/risk_eval.md):
 * at 40, 3/90 honest scripts vs 180/180 suspicious scripts were flagged;
 * at 60, 1/90 vs 63/180. The score is advisory; a reviewer decides.
 */
export const RISK_BANDS = {
  LOW: 20,
  MEDIUM: 40,
  HIGH: 60,
  CRITICAL: 80,
  FLAG: 40,
} as const;

/**
 * Per-event weights derived from the signal table (the marginal value of
 * the first event). Kept for backwards compatibility with v1 callers.
 */
export const RISK_WEIGHTS: Record<string, RiskWeight> = Object.fromEntries(
  Object.entries(RISK_SIGNALS).map(([type, s]) => {
    const firstUnit = s.kind === 'count' ? 1 : (s.defaultSeconds ?? 1);
    const perEvent = Math.round(s.cap * (1 - Math.exp(-firstUnit / s.scale)));
    return [type, { perEvent, cap: s.cap }];
  })
);
