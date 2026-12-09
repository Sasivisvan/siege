// ============================================
// SIEGE — Keystroke rhythm analysis
// ============================================
// Flags typing that no person produces: near-constant key
// intervals (auto-typers, injected input) and bursts of more
// keys per second than anyone types. Shared by the exam
// client (keydown / keyup listeners) and the session
// simulator. Times are the raw event times in ms.
// ============================================

import type { SignalEvent } from './browser';

const MODIFIERS = ['Control', 'Shift', 'Alt', 'Meta'];

interface KeyRecord {
  key: string;
  type: 'keydown' | 'keyup';
  timestamp: number;
}

export class KeystrokeAnalyzer {
  private events: KeyRecord[] = [];
  private lastKeyup: number | null = null;
  private keydownTimes: Record<string, number> = {};

  keyDown(t: number, key: string): SignalEvent[] {
    if (MODIFIERS.includes(key)) return [];
    this.keydownTimes[key] = t;
    // flight time (last keyup -> this keydown) under 20 ms is kept for the analysis
    if (this.lastKeyup !== null && t - this.lastKeyup < 20) this.events.push({ key, type: 'keydown', timestamp: t });
    return [];
  }

  keyUp(t: number, key: string): SignalEvent[] {
    if (MODIFIERS.includes(key)) return [];
    this.lastKeyup = t;
    if (this.keydownTimes[key] === undefined) return [];
    this.events.push({ key, type: 'keyup', timestamp: t });
    if (this.events.length > 40) this.events.shift();
    return this.analyse(t);
  }

  private analyse(now: number): SignalEvent[] {
    const events = this.events;
    if (events.length < 15) return [];
    const out: SignalEvent[] = [];

    // 1. Robotic cadence: almost no variance in key intervals
    const intervals: number[] = [];
    for (let i = 1; i < events.length; i++) intervals.push(events[i].timestamp - events[i - 1].timestamp);
    const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
    const sd = Math.sqrt(intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length);
    if (sd < 15 && mean > 50) {
      out.push({ eventType: 'KEYSTROKE_ANOMALY', timestamp: now, metadata: { reason: 'robotic_cadence', stdDev: Math.round(sd), meanInterval: Math.round(mean) } });
      this.events = [];
      return out;
    }

    // 2. Burst input: more keys in one second than a person types
    const keysInLastSecond = events.filter((e) => e.type === 'keyup' && now - e.timestamp < 1000).length;
    if (keysInLastSecond > 25) {
      out.push({ eventType: 'KEYSTROKE_ANOMALY', timestamp: now, metadata: { reason: 'burst_input_detected', keystrokesPerSecond: keysInLastSecond } });
      this.events = [];
    }
    return out;
  }
}
