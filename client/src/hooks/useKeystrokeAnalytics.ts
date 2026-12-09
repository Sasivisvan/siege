// ============================================
// SIEGE Client — Keystroke Analytics Hook
// ============================================
// Feeds keydown / keyup times into the shared
// KeystrokeAnalyzer (ai/client-signals), which flags
// robotic cadence and impossible typing bursts. The
// session simulator uses the same analyzer.
// ============================================

import { useEffect, useRef } from 'react';
import { KeystrokeAnalyzer } from '@ai/client-signals/keystrokes';
import type { SignalEvent } from '@ai/client-signals/browser';

interface KeystrokeAnalyticsOptions {
  enabled: boolean;
  onAnomaly: (events: SignalEvent[]) => void;
}

export function useKeystrokeAnalytics({ enabled, onAnomaly }: KeystrokeAnalyticsOptions) {
  const analyzerRef = useRef<KeystrokeAnalyzer | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const analyzer = (analyzerRef.current ??= new KeystrokeAnalyzer());

    const handleKeyDown = (e: KeyboardEvent) => {
      const events = analyzer.keyDown(Date.now(), e.key);
      if (events.length) onAnomaly(events);
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      const events = analyzer.keyUp(Date.now(), e.key);
      if (events.length) onAnomaly(events);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [enabled, onAnomaly]);
}
