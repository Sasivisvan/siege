// ============================================
// SIEGE — Risk Signal Configuration, model v3
// ============================================
// v3 keeps the v2 form (each signal saturates, signals combine
// as a noisy-OR, the score splits back into additive points per
// signal) and changes WHAT is counted, using metadata the
// client now derives from raw behaviour:
//
//  - tab switches: a page-hidden switch (another tab) is its
//    own signal and weighs more than a focus-only blur (a
//    notification, another window in front);
//  - clipboard: pasted text from outside the exam counts by
//    length (a long paste weighs more than a short one); copies,
//    cuts and pastes of text copied inside the exam are a
//    separate, light signal;
//  - head pose: glances away are counted per glance and by
//    direction, so repeated downward glances weigh more than a
//    few long upward or sideways thinking glances, and a long
//    glance no longer adds up seconds;
//  - low light: camera evidence recorded in low light (face
//    missing, head pose, a second face, a phone) is not
//    scored. It is listed as degraded evidence, and the session
//    gets an evidence-quality flag for the reviewer instead;
//    the client also runs an environment check on the first
//    frames and asks the candidate to turn on a light.
//
// Tuned on the tuning set and held-out set v1, which are both
// seen data for this model (see docs/results/).
// ============================================

export type EvidenceKindV3 = 'count' | 'duration' | 'units';

export interface RiskSignalV3 {
  label: string;
  category: 'vision' | 'browser' | 'behaviour' | 'integrity' | 'environment';
  /**
   * count = number of events; duration = sum of episode seconds;
   * units = sum of per-event weights in [0, 1] (see scorerV3.ts).
   */
  kind: EvidenceKindV3;
  /** Maximum contribution of this signal, 0-100. */
  cap: number;
  /** Evidence needed to reach ~63% of the cap. */
  scale: number;
  /** Seconds assumed for a duration event without `durationMs`. */
  defaultSeconds?: number;
  hard?: boolean;
  /** Telemetry event type this signal is computed from. */
  source: string;
  phrase: string;
}

export const RISK_SIGNALS_V3: Record<string, RiskSignalV3> = {
  // --- Vision ---
  FACE_MISSING: {
    label: 'Face not visible', category: 'vision', kind: 'duration', source: 'FACE_MISSING',
    cap: 50, scale: 40, defaultSeconds: 10,
    phrase: 'was not visible on camera',
  },
  MULTIPLE_FACES: {
    label: 'Multiple faces', category: 'vision', kind: 'duration', source: 'MULTIPLE_FACES',
    cap: 70, scale: 12, defaultSeconds: 5,
    phrase: 'had another person in view',
  },
  HEAD_DOWN: {
    label: 'Looking down (repeated)', category: 'vision', kind: 'count', source: 'HEAD_AWAY',
    cap: 70, scale: 5,
    phrase: 'looked down, away from the screen',
  },
  HEAD_SIDE: {
    label: 'Looking to the side', category: 'vision', kind: 'count', source: 'HEAD_AWAY',
    cap: 30, scale: 6,
    phrase: 'turned their head to the side',
  },
  HEAD_UP: {
    label: 'Looking up', category: 'vision', kind: 'count', source: 'HEAD_AWAY',
    cap: 15, scale: 8,
    phrase: 'looked up, away from the screen',
  },
  PHONE_DETECTED: {
    label: 'Phone in view', category: 'vision', kind: 'count', source: 'PHONE_DETECTED',
    cap: 70, scale: 1,
    phrase: 'had a phone visible on camera',
  },
  LIVENESS_FAIL: {
    label: 'Liveness check failed', category: 'vision', kind: 'count', source: 'LIVENESS_FAIL',
    cap: 40, scale: 1,
    phrase: 'failed a liveness check',
  },
  CAMERA_UNAVAILABLE: {
    label: 'Camera unavailable', category: 'vision', kind: 'count', source: 'CAMERA_UNAVAILABLE',
    cap: 30, scale: 1,
    phrase: 'had no working camera',
  },

  // --- Browser focus / lockdown ---
  TAB_HIDDEN: {
    label: 'Switched to another tab', category: 'browser', kind: 'count', source: 'TAB_SWITCH',
    cap: 70, scale: 1.5,
    phrase: 'switched to another tab (exam page hidden)',
  },
  FOCUS_LOST: {
    label: 'Focus left the exam', category: 'browser', kind: 'count', source: 'TAB_SWITCH',
    cap: 35, scale: 4,
    phrase: 'moved focus away from the exam (page still visible)',
  },
  FULLSCREEN_EXIT: {
    label: 'Exited fullscreen', category: 'browser', kind: 'count', source: 'FULLSCREEN_EXIT',
    cap: 35, scale: 2,
    phrase: 'exited fullscreen',
  },
  SHORTCUT_BLOCKED: {
    label: 'Blocked shortcut / devtools', category: 'browser', kind: 'count', source: 'SHORTCUT_BLOCKED',
    cap: 25, scale: 3,
    phrase: 'tried a blocked shortcut (devtools, print, view-source)',
  },
  CONTEXT_MENU: {
    label: 'Right-click attempts', category: 'browser', kind: 'count', source: 'CONTEXT_MENU',
    cap: 10, scale: 4,
    phrase: 'opened the context menu',
  },
  WINDOW_RESIZE: {
    label: 'Window shrunk', category: 'browser', kind: 'count', source: 'WINDOW_RESIZE',
    cap: 35, scale: 2,
    phrase: 'shrank the exam window (possible split screen)',
  },

  // --- Behaviour ---
  PASTE_EXTERNAL: {
    label: 'Copy / paste: text from outside the exam', category: 'behaviour', kind: 'units', source: 'COPY_PASTE',
    cap: 60, scale: 1.5,
    phrase: 'pasted text that was not copied inside the exam',
  },
  CLIPBOARD_MINOR: {
    label: 'Copy / paste: copies and exam-text pastes', category: 'behaviour', kind: 'count', source: 'COPY_PASTE',
    cap: 10, scale: 4,
    phrase: 'copied, cut, or pasted text copied inside the exam',
  },
  KEYSTROKE_ANOMALY: {
    label: 'Keystroke anomaly', category: 'behaviour', kind: 'count', source: 'KEYSTROKE_ANOMALY',
    cap: 25, scale: 3,
    phrase: 'typed with an unusual rhythm',
  },

  // --- Environment / lockdown ---
  SEB_ABSENT: {
    label: 'Not in Safe Exam Browser', category: 'environment', kind: 'count', source: 'SEB_ABSENT',
    cap: 15, scale: 1,
    phrase: 'took the exam outside Safe Exam Browser',
  },
  MULTI_SCREEN: {
    label: 'Extended display', category: 'environment', kind: 'count', source: 'MULTI_SCREEN',
    cap: 30, scale: 1,
    phrase: 'had a second display attached',
  },

  // --- Integrity of the session itself ---
  HEARTBEAT_TIMEOUT: {
    label: 'Telemetry went silent', category: 'integrity', kind: 'count', source: 'HEARTBEAT_TIMEOUT',
    cap: 30, scale: 1,
    phrase: 'stopped sending heartbeats',
  },
  SEB_INVALID: {
    label: 'Invalid SEB keys', category: 'integrity', kind: 'count', source: 'SEB_INVALID',
    cap: 60, scale: 1,
    phrase: 'sent Safe Exam Browser keys that did not match this exam',
  },
  API_MANIPULATION: {
    label: 'Tampered telemetry', category: 'integrity', kind: 'count', source: 'API_MANIPULATION',
    cap: 100, scale: 1, hard: true,
    phrase: 'sent telemetry with an invalid signature',
  },
};

export const PARAMS_V3 = {
  /** A pasted text from outside the exam of this many characters counts as one full unit. */
  pasteFullChars: 200,
  /** Low light for at least this long (LOW_LIGHT episodes, seconds) marks the session's evidence as degraded. */
  degradedLowLightSec: 60,
};

/** Recorded, never scored. */
export const INFORMATIONAL_EVENTS_V3 = new Set(['HEARTBEAT', 'SEB_VERIFIED', 'PERF_SAMPLE', 'ENV_CHECK', 'LOW_LIGHT', 'FOCUS_RETURNED']);

/** Every event type the v3 scorer understands. */
export const KNOWN_EVENT_TYPES_V3 = [
  ...new Set([...Object.values(RISK_SIGNALS_V3).map((s) => s.source), ...INFORMATIONAL_EVENTS_V3]),
];

/** Risk bands. A session at or above FLAG goes to the human review queue. */
export const RISK_BANDS_V3 = {
  LOW: 20,
  MEDIUM: 40,
  HIGH: 60,
  CRITICAL: 80,
  FLAG: 40,
} as const;
