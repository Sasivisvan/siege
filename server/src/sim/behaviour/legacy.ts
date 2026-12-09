// ============================================
// SIEGE — Legacy scripted sets as raw behaviour
// ============================================
// The tuning set (scenarios.ts) and held-out set v1
// (heldout.ts) were written as telemetry events. To run them
// through the raw-behaviour simulator, every legacy event is
// translated back into the behaviour that produces it, and the
// script is rendered in replay mode (render.ts). `replayLegacy`
// checks that the derived events equal the legacy events
// (type, time, duration, count), so both sets keep producing
// exactly the numbers committed for the frozen v2 model.
//
// Translation choices (the legacy events do not say):
//  - HEAD_AWAY without a direction -> a sideways head turn
//    ('side' -> left, 'up' -> up, 'down' -> down);
//  - a session whose FACE_MISSING events carry reason
//    'low_light' is in a dark room (luma 30) for the whole
//    exam; every other session is in a lit room (luma 120);
//  - TAB_SWITCH type 'visibility' -> another tab (page hidden);
//    type 'blur' or no type -> focus to another window (page
//    visible); neither has a known return time;
//  - COPY_PASTE -> a copy / paste of `textLength` characters;
//    pasted text never comes from an earlier copy in the exam;
//  - KEYSTROKE_ANOMALY -> 15 auto-typed keys, 80 ms apart;
//  - PHONE_DETECTED -> a phone in view for the 1 s before the
//    event, at the event's confidence;
//  - WINDOW_RESIZE -> the window shrinks to half the screen;
//    MULTI_SCREEN -> a page load with an extended display;
//    SHORTCUT_BLOCKED -> F12.
// ============================================

import { SessionScript } from './script.js';
import { renderReplay, renderSession, type TelemetryEvent } from './render.js';
import type { SimEvent } from '../scenarios.js';

export const LEGACY_DARK_ROOM_LUMA = 30;
export const LEGACY_LIT_ROOM_LUMA = 120;

/** Events the client derives that the legacy scripts never contained (not scored by v2). */
const DERIVED_ONLY = new Set(['ENV_CHECK', 'LOW_LIGHT', 'FOCUS_RETURNED']);

export function legacyToScript(events: SimEvent[], examMinutes: number, seed = 1): SessionScript {
  const s = new SessionScript({ examMinutes, seed });
  s.strict = false;
  const dark = events.some((e) => e.eventType === 'FACE_MISSING' && e.metadata.reason === 'low_light');
  s.room({ luma: dark ? LEGACY_DARK_ROOM_LUMA : LEGACY_LIT_ROOM_LUMA });
  for (const e of events) {
    const at = e.timestamp / 1000;
    const m = e.metadata ?? {};
    const seconds = Number(m.durationMs) / 1000;
    switch (e.eventType) {
      case 'HEAD_AWAY': {
        const d = m.direction === 'down' ? 'down' : m.direction === 'up' ? 'up' : 'left';
        s.lookAway({ at, seconds, direction: d });
        break;
      }
      case 'FACE_MISSING':
        s.faceHidden({ at, seconds });
        break;
      case 'MULTIPLE_FACES':
        s.otherPerson({ at, seconds });
        break;
      case 'PHONE_DETECTED':
        s.phoneInView({ at: at - 1, seconds: 1, detectorScore: Number(m.confidence) });
        break;
      case 'TAB_SWITCH':
        s.addUnreturnedSwitch(m.type === 'visibility' ? 'switchTab' : 'switchApp', e.timestamp);
        break;
      case 'COPY_PASTE':
        if (m.action === 'copy') s.copy({ at, chars: Number(m.textLength ?? 0) });
        else if (m.action === 'cut') s.cut({ at, chars: Number(m.textLength ?? 0) });
        else s.paste({ at, chars: Number(m.textLength ?? 0) });
        break;
      case 'CONTEXT_MENU':
        s.rightClick({ at });
        break;
      case 'KEYSTROKE_ANOMALY':
        // 15th key-up lands exactly at the legacy timestamp
        s.type({ at: (e.timestamp - 14 * 80 - 30) / 1000, keys: 15, intervalMs: 80, jitterMs: 0, dwellMs: 30 });
        break;
      case 'FULLSCREEN_EXIT':
        s.exitFullscreen({ at });
        break;
      case 'WINDOW_RESIZE':
        s.resizeWindow({ at, widthFraction: 0.5, heightFraction: 0.5 });
        break;
      case 'MULTI_SCREEN':
        s.pageLoad({ at, extendedDisplay: true });
        break;
      case 'SHORTCUT_BLOCKED':
        s.pressShortcut({ at, key: 'F12' });
        break;
      default:
        throw new Error(`legacy event type without a behaviour translation: ${e.eventType}`);
    }
  }
  return s;
}

/** The parts of an event the frozen v2 and v1 scorers read. */
const key = (e: { eventType: string; timestamp: number; metadata?: Record<string, unknown> }) =>
  `${e.eventType}@${e.timestamp}/${e.metadata?.durationMs ?? '-'}`;

export function scoredEventKeys(events: TelemetryEvent[]): string[] {
  return events.filter((e) => !DERIVED_ONLY.has(e.eventType)).map(key).sort();
}

/**
 * Translate a legacy session to raw behaviour, derive its telemetry in replay
 * mode, and check it reproduces the legacy events. Throws on any difference.
 */
export function replayLegacy(events: SimEvent[], examMinutes: number, label: string): TelemetryEvent[] {
  const derived = renderReplay(legacyToScript(events, examMinutes));
  const a = scoredEventKeys(derived);
  const b = events.map(key).sort();
  if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
    const missing = b.filter((x) => !a.includes(x));
    const extra = a.filter((x) => !b.includes(x));
    throw new Error(`${label}: replay does not reproduce the legacy events (missing ${missing.slice(0, 5).join(', ')}; extra ${extra.slice(0, 5).join(', ')})`);
  }
  return derived;
}

/** True if rendering the legacy session on one live timeline gives different scored events than replay. */
export function liveDiffersFromReplay(events: SimEvent[], examMinutes: number): boolean {
  const live = scoredEventKeys(renderSession(legacyToScript(events, examMinutes)));
  const legacy = events.map(key).sort();
  return live.length !== legacy.length || live.some((x, i) => x !== legacy[i]);
}
