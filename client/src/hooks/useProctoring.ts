// ============================================
// SIEGE Client — Proctoring Hook
// ============================================
// In-browser AI proctoring + behavioural telemetry.
//
// Vision (runs locally; no video leaves the browser):
//   face-api.js SSD MobileNet v1 + 68-point landmarks
//   -> face count, head pose and its direction (down / up /
//   side) vs. a per-candidate baseline
//   COCO-SSD (lite MobileNet v2) -> "cell phone" boxes
//   Mean frame brightness -> environment check at the start,
//   LOW_LIGHT episodes, low-light marks on camera evidence
//   Frames feed a debounced EpisodeTracker (ai/client-vision),
//   so events are reported once per episode with a duration.
//
// Browser/behaviour: tab switches (page hidden vs focus-only),
// fullscreen exits, copy/paste/cut (length, and whether a
// pasted text was copied inside the exam), context menu,
// devtools/print/save shortcuts, window shrinking, extended
// displays, keystroke rhythm. The raw DOM events go through
// BrowserSignals (ai/client-signals), the same code the
// session simulator uses.
//
// Events are queued, HMAC-signed and flushed every 10 s; the
// server computes the authoritative risk score.
// ============================================

"use client";

import { useEffect, useState, useRef, useCallback } from 'react';
import { enqueueTelemetry, flushTelemetry, sendHeartbeat } from '@/lib/telemetry';
import { useKeystrokeAnalytics } from '@/hooks/useKeystrokeAnalytics';
import { EpisodeTracker } from '@ai/client-vision/episodes';
import { estimateHeadPose, HeadPoseBaseline, type HeadDirection } from '@ai/client-vision/headPose';
import { meanLuma, isLowLight, type EnvironmentCheckResult } from '@ai/client-vision/lighting';
import { BrowserSignals, type SignalEvent } from '@ai/client-signals/browser';
import fpPromise from '@fingerprintjs/fingerprintjs';

const TELEMETRY_FLUSH_INTERVAL = 10_000;
const HEARTBEAT_INTERVAL = 20_000;
const FRAME_INTERVAL = 1_000; // analyse ~1 frame per second
const PERF_SAMPLE_INTERVAL = 60_000;
const CANVAS_W = 320;
const CANVAS_H = 240;
const LUMA_W = 32; // brightness is measured on a 32x24 downscaled copy of the frame
const LUMA_H = 24;

/* eslint-disable @typescript-eslint/no-explicit-any */
let modelsPromise: Promise<void> | null = null;
let faceapi: any = null;
let cocoSsdModel: any = null;
let tfBackend = 'unknown';
let modelsLoaded = false;
const WARMUP_FRAMES = 3; // first inferences include WebGL shader compilation

/** Load vision models once per page (shared across hook instances). */
export function loadModels(): Promise<void> {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      faceapi = await import('@vladmandic/face-api');
      const tf = faceapi.tf;
      await tf.ready();
      tfBackend = tf.getBackend?.() ?? 'unknown';
      await faceapi.nets.ssdMobilenetv1.loadFromUri('/models');
      await faceapi.nets.faceLandmark68Net.loadFromUri('/models');
      const cocoSsd = await import('@tensorflow-models/coco-ssd');
      cocoSsdModel = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
      modelsLoaded = true;
    })().catch((err) => {
      modelsPromise = null;
      throw err;
    });
  }
  return modelsPromise;
}

export interface FrameTiming {
  faceMs: number;
  phoneMs: number;
  totalMs: number;
}

export interface PerfStats {
  frames: number;
  backend: string;
  faceP50: number;
  faceP95: number;
  phoneP50: number;
  totalP50: number;
  totalP95: number;
}

/** Run both detectors on one frame and time them. Exported for the benchmark page. */
export async function analyseFrame(input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement) {
  const t0 = performance.now();
  const faces = await faceapi
    .detectAllFaces(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 }))
    .withFaceLandmarks();
  const t1 = performance.now();
  const predictions = cocoSsdModel ? await cocoSsdModel.detect(input, 5, 0.3) : [];
  const t2 = performance.now();
  const phones = predictions.filter((p: any) => p.class === 'cell phone');
  return {
    faces,
    phones,
    timing: { faceMs: t1 - t0, phoneMs: t2 - t1, totalMs: t2 - t0 } as FrameTiming,
  };
}

export function getBackend() {
  return tfBackend;
}

const percentile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};

export function summariseTimings(timings: FrameTiming[]): PerfStats {
  return {
    frames: timings.length,
    backend: tfBackend,
    faceP50: percentile(timings.map((t) => t.faceMs), 0.5),
    faceP95: percentile(timings.map((t) => t.faceMs), 0.95),
    phoneP50: percentile(timings.map((t) => t.phoneMs), 0.5),
    totalP50: percentile(timings.map((t) => t.totalMs), 0.5),
    totalP95: percentile(timings.map((t) => t.totalMs), 0.95),
  };
}

interface ProctoringState {
  webcamReady: boolean;
  cameraError: string | null;
  modelsReady: boolean;
  riskScore: number;
  riskLevel: string;
  isFullscreen: boolean;
  isLocked: boolean;
  tabSwitchCount: number;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  facesCount: number;
  phonesCount: number;
  headAway: boolean;
  perf: PerfStats | null;
  eventsQueued: number;
  /** Environment check from the first frames (null until done). */
  environment: EnvironmentCheckResult | null;
  /** The current frame is too dark for reliable detection. */
  lowLight: boolean;
  /** Flush pending episodes + telemetry now (call before submitting). */
  finish: () => Promise<void>;
}

interface UseProctoringOptions {
  sessionId: string | null;
  hmacSecret: string | null;
  enabled: boolean;
  webcamRequired?: boolean;
  copyPasteBlocked?: boolean;
  currentQuestion?: number;
}

export function useProctoring({
  sessionId,
  hmacSecret,
  enabled,
  webcamRequired = true,
  copyPasteBlocked = true,
  currentQuestion,
}: UseProctoringOptions): ProctoringState {
  const [webcamReady, setWebcamReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelsReady, setModelsReady] = useState(false);
  const [riskScore, setRiskScore] = useState(0);
  const [riskLevel, setRiskLevel] = useState('clean');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [facesCount, setFacesCount] = useState(0);
  const [phonesCount, setPhonesCount] = useState(0);
  const [headAway, setHeadAway] = useState(false);
  const [perf, setPerf] = useState<PerfStats | null>(null);
  const [eventsQueued, setEventsQueued] = useState(0);
  const [environment, setEnvironment] = useState<EnvironmentCheckResult | null>(null);
  const [lowLight, setLowLight] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackerRef = useRef(new EpisodeTracker());
  const poseRef = useRef(new HeadPoseBaseline());
  const timingsRef = useRef<FrameTiming[]>([]);
  const questionRef = useRef<number | undefined>(currentQuestion);
  const visitorIdRef = useRef<string | null>(null);
  const signalsRef = useRef(new BrowserSignals({ copyPasteBlocked }));
  const lumaCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    questionRef.current = currentQuestion;
  }, [currentQuestion]);

  useEffect(() => {
    fpPromise
      .load()
      .then((fp) => fp.get())
      .then((r) => (visitorIdRef.current = r.visitorId))
      .catch(() => undefined);
  }, []);

  const emit = useCallback((eventType: string, metadata: Record<string, unknown> = {}, timestamp = Date.now()) => {
    enqueueTelemetry({
      eventType,
      timestamp,
      metadata: { ...metadata, visitorId: visitorIdRef.current },
      questionIndex: questionRef.current,
    });
    setEventsQueued((n) => n + 1);
  }, []);

  const emitAll = useCallback((events: SignalEvent[]) => {
    for (const e of events) {
      if (e.eventType === 'TAB_SWITCH') setTabSwitchCount((c) => c + 1);
      emit(e.eventType, e.metadata, e.timestamp);
    }
  }, [emit]);

  useKeystrokeAnalytics({ enabled, onAnomaly: emitAll });

  // --- Webcam + vision loop ---
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastPerfSample = Date.now();
    let analysedFrames = 0;

    async function startWebcam() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          emitAll(signalsRef.current.cameraUnavailable(Date.now(), 'track_ended'));
          setWebcamReady(false);
        });
        setWebcamReady(true);
        setCameraError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setCameraError(message);
        setWebcamReady(false);
        if (webcamRequired) emitAll(signalsRef.current.cameraUnavailable(Date.now(), message));
      }
    }

    function attachStream(video: HTMLVideoElement) {
      // The <video> can mount after the stream is ready (e.g. after entering fullscreen)
      if (streamRef.current && video.srcObject !== streamRef.current) {
        video.muted = true;
        video.srcObject = streamRef.current;
        video.play().catch(() => undefined);
      }
    }

    function draw(video: HTMLVideoElement, faces: any[], phones: any[]) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
      ctx.save();
      // mirror so the candidate sees a selfie view; boxes are drawn in the same frame
      ctx.translate(CANVAS_W, 0);
      ctx.scale(-1, 1);
      ctx.filter = 'brightness(1.2) contrast(1.15)';
      ctx.drawImage(video, 0, 0, CANVAS_W, CANVAS_H);
      ctx.filter = 'none';
      const sx = CANVAS_W / (video.videoWidth || CANVAS_W);
      const sy = CANVAS_H / (video.videoHeight || CANVAS_H);
      ctx.lineWidth = 2;
      ctx.strokeStyle = faces.length === 1 ? '#00ff66' : '#ffcc00';
      for (const f of faces) {
        const b = f.detection.box;
        ctx.strokeRect(b.x * sx, b.y * sy, b.width * sx, b.height * sy);
      }
      ctx.strokeStyle = '#ff3333';
      for (const p of phones) {
        const [x, y, w, h] = p.bbox;
        ctx.strokeRect(x * sx, y * sy, w * sx, h * sy);
      }
      ctx.restore();
    }

    /** Mean brightness of the frame, on a small downscaled copy. */
    function frameLuma(video: HTMLVideoElement): number | undefined {
      try {
        const c = (lumaCanvasRef.current ??= document.createElement('canvas'));
        c.width = LUMA_W;
        c.height = LUMA_H;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return undefined;
        ctx.drawImage(video, 0, 0, LUMA_W, LUMA_H);
        return meanLuma(ctx.getImageData(0, 0, LUMA_W, LUMA_H).data);
      } catch {
        return undefined;
      }
    }

    async function tick() {
      if (cancelled) return;
      const video = videoRef.current;
      try {
        if (video) attachStream(video);
        if (video && modelsLoaded && video.readyState >= 2) {
          const { faces, phones, timing } = await analyseFrame(video);
          analysedFrames++;
          if (analysedFrames > WARMUP_FRAMES) timingsRef.current.push(timing);
          if (timingsRef.current.length > 300) timingsRef.current.shift();

          let away = false;
          let direction: HeadDirection | null = null;
          if (faces.length === 1) {
            const pose = estimateHeadPose(faces[0].landmarks.positions);
            if (pose) ({ away, direction } = poseRef.current.classify(pose));
          }
          const phoneScore = phones.reduce((m: number, p: any) => Math.max(m, p.score), 0);
          const luma = frameLuma(video);
          const events = trackerRef.current.observe({ t: Date.now(), faces: faces.length, phoneScore, headAway: away, headDirection: direction, luma });
          for (const e of events) emit(e.eventType, e.metadata, e.timestamp);
          if (trackerRef.current.environment) setEnvironment(trackerRef.current.environment);
          setLowLight(isLowLight(luma));

          setFacesCount(faces.length);
          setPhonesCount(phones.filter((p: any) => p.score >= 0.5).length);
          setHeadAway(away);
          draw(video, faces, phones);

          if (timingsRef.current.length && timingsRef.current.length % 5 === 0) setPerf(summariseTimings(timingsRef.current));
          if (Date.now() - lastPerfSample > PERF_SAMPLE_INTERVAL) {
            lastPerfSample = Date.now();
            emit('PERF_SAMPLE', summariseTimings(timingsRef.current) as unknown as Record<string, unknown>);
          }
        }
      } catch (err) {
        console.warn('[Proctoring] frame analysis failed', err);
      }
      if (!cancelled) timer = setTimeout(tick, FRAME_INTERVAL);
    }

    startWebcam();
    loadModels()
      .then(() => !cancelled && setModelsReady(true))
      .catch((err) => console.error('[Proctoring] model load failed', err));
    timer = setTimeout(tick, 500);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      for (const e of trackerRef.current.flush(Date.now())) emit(e.eventType, e.metadata, e.timestamp);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [enabled, emit, emitAll, webcamRequired]);

  // --- Browser / behavioural signals ---
  useEffect(() => {
    if (!enabled) return;

    const signals = signalsRef.current;
    let resolveTimer: ReturnType<typeof setTimeout> | null = null;
    // A blur waits briefly for visibilitychange(hidden): a page-hidden tab switch
    // and a focus-only blur (notification, other window) are reported differently.
    const schedulePoll = () => {
      if (resolveTimer) clearTimeout(resolveTimer);
      resolveTimer = setTimeout(() => emitAll(signals.poll(Date.now())), 1100);
    };
    const onVisibility = () => {
      emitAll(signals.visibility(Date.now(), document.hidden));
      if (document.hidden) schedulePoll();
    };
    const onBlur = () => {
      emitAll(signals.blur(Date.now(), document.hidden));
      schedulePoll();
    };
    const onFocus = () => emitAll(signals.focus(Date.now()));

    function onFullscreenChange() {
      const fs = !!document.fullscreenElement;
      setIsFullscreen(fs);
      emitAll(signals.fullscreenChange(Date.now(), fs));
    }

    /** Text the candidate selected (inputs and textareas keep their own selection). */
    function selectedText(): string {
      const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && typeof el.selectionStart === 'number') {
        return el.value.slice(el.selectionStart, el.selectionEnd ?? el.selectionStart);
      }
      return window.getSelection()?.toString() ?? '';
    }

    function onClipboard(e: ClipboardEvent) {
      if (copyPasteBlocked) e.preventDefault();
      const action = e.type as 'copy' | 'cut' | 'paste';
      const text = action === 'paste' ? e.clipboardData?.getData('text') ?? '' : selectedText();
      emitAll(signals.clipboard(Date.now(), action, text));
    }

    function onContextMenu(e: MouseEvent) {
      e.preventDefault();
      emitAll(signals.contextMenu(Date.now()));
    }

    function onKeyDown(e: KeyboardEvent) {
      const events = signals.keyDown(Date.now(), e);
      if (events.length) {
        e.preventDefault();
        emitAll(events);
      }
    }

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    function onResize() {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        emitAll(signals.windowSettled(Date.now(), {
          innerWidth: window.innerWidth, innerHeight: window.innerHeight,
          availWidth: window.screen.availWidth, availHeight: window.screen.availHeight,
        }));
      }, 800);
    }

    // Window Management API: true when a second display is attached
    emitAll(signals.displayCheck(Date.now(), (window.screen as any).isExtended === true));

    setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('copy', onClipboard);
    document.addEventListener('cut', onClipboard);
    document.addEventListener('paste', onClipboard);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('copy', onClipboard);
      document.removeEventListener('cut', onClipboard);
      document.removeEventListener('paste', onClipboard);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (resolveTimer) clearTimeout(resolveTimer);
    };
  }, [enabled, emitAll, copyPasteBlocked]);

  const flush = useCallback(async () => {
    if (!sessionId || !hmacSecret) return;
    const result = await flushTelemetry(sessionId, hmacSecret);
    if (result) {
      setRiskScore(result.sessionRisk);
      if (result.level) setRiskLevel(result.level);
      setEventsQueued(0);
    }
  }, [sessionId, hmacSecret]);

  // --- Telemetry flush ---
  useEffect(() => {
    if (!enabled || !sessionId || !hmacSecret) return;
    const id = setInterval(() => flush().catch((err) => console.error('[Proctoring] flush failed', err)), TELEMETRY_FLUSH_INTERVAL);
    return () => clearInterval(id);
  }, [enabled, sessionId, hmacSecret, flush]);

  // --- Heartbeat ---
  useEffect(() => {
    if (!enabled || !sessionId) return;
    const beat = () =>
      sendHeartbeat(sessionId)
        .then((r) => r.examLocked && setIsLocked(true))
        .catch((err) => console.error('[Proctoring] heartbeat failed', err));
    beat();
    const id = setInterval(beat, HEARTBEAT_INTERVAL);
    return () => clearInterval(id);
  }, [enabled, sessionId]);

  // Expose live stats for the benchmark / e2e harness
  useEffect(() => {
    (window as any).__siegeProctoring = { perf, facesCount, phonesCount, headAway, webcamReady, modelsReady, environment, lowLight };
  }, [perf, facesCount, phonesCount, headAway, webcamReady, modelsReady, environment, lowLight]);

  const finish = useCallback(async () => {
    for (const e of trackerRef.current.flush(Date.now())) emit(e.eventType, e.metadata, e.timestamp);
    emitAll(signalsRef.current.flush(Date.now()));
    if (timingsRef.current.length) emit('PERF_SAMPLE', summariseTimings(timingsRef.current) as unknown as Record<string, unknown>);
    await flush().catch(() => undefined);
  }, [emit, emitAll, flush]);

  return {
    webcamReady,
    cameraError,
    modelsReady,
    riskScore,
    riskLevel,
    isFullscreen,
    isLocked,
    tabSwitchCount,
    videoRef,
    canvasRef,
    facesCount,
    phonesCount,
    headAway,
    perf,
    eventsQueued,
    environment,
    lowLight,
    finish,
  };
}
