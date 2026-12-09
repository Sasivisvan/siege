// ============================================
// SIEGE — Browser and behaviour signal derivation
// ============================================
// Turns raw browser events (blur, visibilitychange, focus,
// clipboard, context menu, key presses, fullscreen changes,
// window size, display layout, camera track state) into the
// telemetry events the server scores. The exam client calls
// these methods from its DOM listeners; the session simulator
// (server/src/sim/behaviour) calls the same methods from
// scripted candidate behaviour, so both produce events the
// same way.
//
// Every method takes the time of the raw event (ms) and
// returns the telemetry events it completes.
// ============================================

export interface SignalEvent {
  eventType: string;
  timestamp: number;
  metadata: Record<string, unknown>;
}

export interface BrowserSignalOptions {
  /** Copy / cut / paste are prevented (still recorded). */
  copyPasteBlocked: boolean;
  /** A second focus loss within this window of the previous one is the same switch. */
  focusDebounceMs: number;
  /** A blur waits this long for visibilitychange(hidden) before it is reported as focus-only. */
  focusResolveMs: number;
  /** Copied / cut texts remembered for matching later pastes. */
  clipboardMemory: number;
}

export const DEFAULT_BROWSER_SIGNAL_OPTIONS: BrowserSignalOptions = {
  copyPasteBlocked: true,
  focusDebounceMs: 1500,
  focusResolveMs: 1000,
  clipboardMemory: 50,
};

export interface WindowGeometry {
  innerWidth: number;
  innerHeight: number;
  availWidth: number;
  availHeight: number;
}

/** 32-bit FNV-1a hash; only a fingerprint of copied text is kept, never the text. */
export function textFingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

export interface ShortcutKey {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** Shortcuts the exam blocks: devtools, view-source, print, save. Returns the reported key name or null. */
export function blockedShortcut(e: ShortcutKey): string | null {
  const mod = !!(e.ctrlKey || e.metaKey);
  const k = e.key.toLowerCase();
  const devtools = e.key === 'F12' || (mod && !!e.shiftKey && ['i', 'j', 'c'].includes(k)) || (!!e.metaKey && !!e.altKey && ['i', 'j', 'c'].includes(k));
  const other = mod && ['u', 'p', 's'].includes(k);
  if (!devtools && !other) return null;
  return `${mod ? 'mod+' : ''}${e.shiftKey ? 'shift+' : ''}${e.key}`;
}

export class BrowserSignals {
  private readonly opt: BrowserSignalOptions;
  private lastFocusLoss = -Infinity;
  /** A focus loss that has not been reported yet (waiting to see if the page gets hidden). */
  private pending: { t: number; type: 'blur' | 'visibility' } | null = null;
  /** The current away period (from the reported loss until focus / visibility returns). */
  private away: { t: number; type: 'blur' | 'visibility' } | null = null;
  private copied: string[] = [];
  private shrunk = false;
  private _tabSwitches = 0;

  constructor(options: Partial<BrowserSignalOptions> = {}) {
    this.opt = { ...DEFAULT_BROWSER_SIGNAL_OPTIONS, ...options };
  }

  get tabSwitches() {
    return this._tabSwitches;
  }

  /** Report a pending focus loss whose resolve window has passed (or `force`). */
  private resolve(t: number, force: boolean, out: SignalEvent[]) {
    if (!this.pending) return;
    if (!force && t - this.pending.t < this.opt.focusResolveMs) return;
    const p = this.pending;
    this.pending = null;
    this._tabSwitches++;
    out.push({ eventType: 'TAB_SWITCH', timestamp: p.t, metadata: { type: p.type } });
  }

  private focusLost(t: number, type: 'blur' | 'visibility', out: SignalEvent[]) {
    this.resolve(t, false, out);
    if (this.pending && type === 'visibility') {
      // blur came first; the page is now hidden too: same switch, upgrade it
      this.pending.type = 'visibility';
      if (this.away) this.away.type = 'visibility';
      return;
    }
    if (t - this.lastFocusLoss < this.opt.focusDebounceMs) {
      if (type === 'visibility' && this.away) this.away.type = 'visibility';
      return;
    }
    this.lastFocusLoss = t;
    this.pending = { t, type };
    this.away = { t, type };
  }

  private focusBack(t: number, out: SignalEvent[]) {
    this.resolve(t, true, out);
    if (!this.away) return;
    out.push({ eventType: 'FOCUS_RETURNED', timestamp: t, metadata: { awayMs: t - this.away.t, type: this.away.type } });
    this.away = null;
  }

  /** window blur; `documentHidden` is document.hidden at that moment. */
  blur(t: number, documentHidden: boolean): SignalEvent[] {
    const out: SignalEvent[] = [];
    this.focusLost(t, documentHidden ? 'visibility' : 'blur', out);
    return out;
  }

  /** document visibilitychange. */
  visibility(t: number, hidden: boolean): SignalEvent[] {
    const out: SignalEvent[] = [];
    if (hidden) this.focusLost(t, 'visibility', out);
    else if (this.away?.type === 'visibility') this.focusBack(t, out);
    return out;
  }

  /** window focus. */
  focus(t: number): SignalEvent[] {
    const out: SignalEvent[] = [];
    this.focusBack(t, out);
    return out;
  }

  /** Call periodically (the client does it on a timer) to report pending focus losses. */
  poll(t: number): SignalEvent[] {
    const out: SignalEvent[] = [];
    this.resolve(t, false, out);
    return out;
  }

  /**
   * copy / cut / paste. `text` is the selected text (copy, cut) or the clipboard
   * text (paste). A paste whose text was copied or cut inside the exam is
   * marked `fromExam`.
   */
  clipboard(t: number, action: 'copy' | 'cut' | 'paste', text: string): SignalEvent[] {
    const fp = textFingerprint(text);
    const meta: Record<string, unknown> = { action, blocked: this.opt.copyPasteBlocked, textLength: text.length };
    if (action === 'paste') {
      meta.fromExam = text.length > 0 && this.copied.includes(fp);
    } else if (text.length > 0) {
      this.copied.push(fp);
      if (this.copied.length > this.opt.clipboardMemory) this.copied.shift();
    }
    return [{ eventType: 'COPY_PASTE', timestamp: t, metadata: meta }];
  }

  contextMenu(t: number): SignalEvent[] {
    return [{ eventType: 'CONTEXT_MENU', timestamp: t, metadata: {} }];
  }

  /** keydown; returns SHORTCUT_BLOCKED for blocked shortcuts (the caller prevents the default). */
  keyDown(t: number, e: ShortcutKey): SignalEvent[] {
    const key = blockedShortcut(e);
    return key ? [{ eventType: 'SHORTCUT_BLOCKED', timestamp: t, metadata: { key } }] : [];
  }

  fullscreenChange(t: number, isFullscreen: boolean): SignalEvent[] {
    return isFullscreen ? [] : [{ eventType: 'FULLSCREEN_EXIT', timestamp: t, metadata: {} }];
  }

  /** Window size after a resize has settled. Reports the transition to a shrunk window once. */
  windowSettled(t: number, g: WindowGeometry): SignalEvent[] {
    const small = g.innerWidth < g.availWidth * 0.75 || g.innerHeight < g.availHeight * 0.6;
    const out: SignalEvent[] = [];
    if (small && !this.shrunk) out.push({ eventType: 'WINDOW_RESIZE', timestamp: t, metadata: { width: g.innerWidth, height: g.innerHeight } });
    this.shrunk = small;
    return out;
  }

  /** Display layout check at page load (Window Management API `screen.isExtended`). */
  displayCheck(t: number, extended: boolean): SignalEvent[] {
    return extended ? [{ eventType: 'MULTI_SCREEN', timestamp: t, metadata: {} }] : [];
  }

  /** The camera track ended or could not be opened. */
  cameraUnavailable(t: number, reason: string): SignalEvent[] {
    return [{ eventType: 'CAMERA_UNAVAILABLE', timestamp: t, metadata: { reason: reason.slice(0, 120) } }];
  }

  /** End of the exam: report anything pending and close an open away period. */
  flush(t: number): SignalEvent[] {
    const out: SignalEvent[] = [];
    this.focusBack(t, out);
    return out;
  }
}
