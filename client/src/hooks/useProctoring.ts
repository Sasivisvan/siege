// ============================================
// SIEGE Client — Proctoring Hook
// ============================================
// In-browser AI proctoring + behavioural telemetry.
//
// Vision (runs locally; no video leaves the browser):
//   face-api.js SSD MobileNet v1 + 68-point landmarks
//   -> face count, head pose vs. a per-candidate baseline
//   COCO-SSD (lite MobileNet v2) -> "cell phone" boxes
//   Frames feed a debounced EpisodeTracker (ai/client-vision),
//   so events are reported once per episode with a duration.
//
// Browser/behaviour: tab switches, fullscreen exits,
// copy/paste/cut, context menu, devtools/print/save shortcuts,
// window shrinking, extended displays, keystroke rhythm.
//
// Events are queued, HMAC-signed and flushed every 10 s; the
// server computes the authoritative risk score.
// ============================================

"use client";

import { useEffect, useState, useRef, useCallback } from 'react';
import { enqueueTelemetry, flushTelemetry, sendHeartbeat } from '@/lib/telemetry';
import { useKeystrokeAnalytics } from '@/hooks/useKeystrokeAnalytics';
import { EpisodeTracker } from '@ai/client-vision/episodes';
import { estimateHeadPose, HeadPoseBaseline } from '@ai/client-vision/headPose';
import fpPromise from '@fingerprintjs/fingerprintjs';

const TELEMETRY_FLUSH_INTERVAL = 10_000;
const HEARTBEAT_INTERVAL = 20_000;
const FRAME_INTERVAL = 1_000; // analyse ~1 frame per second
const PERF_SAMPLE_INTERVAL = 60_000;
const CANVAS_W = 320;
const CANVAS_H = 240;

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

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackerRef = useRef(new EpisodeTracker());
  const poseRef = useRef(new HeadPoseBaseline());
  const timingsRef = useRef<FrameTiming[]>([]);
  const questionRef = useRef<number | undefined>(currentQuestion);
  const visitorIdRef = useRef<string | null>(null);
  const lastFocusLossRef = useRef(0);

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

  useKeystrokeAnalytics({ enabled, onAnomaly: emit });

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
          emit('CAMERA_UNAVAILABLE', { reason: 'track_ended' });
          setWebcamReady(false);
        });
        setWebcamReady(true);
        setCameraError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setCameraError(message);
        setWebcamReady(false);
        if (webcamRequired) emit('CAMERA_UNAVAILABLE', { reason: message.slice(0, 120) });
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
          if (faces.length === 1) {
            const pose = estimateHeadPose(faces[0].landmarks.positions);
            away = pose ? poseRef.current.isAway(pose) : false;
          }
          const phoneScore = phones.reduce((m: number, p: any) => Math.max(m, p.score), 0);
          const events = trackerRef.current.observe({ t: Date.now(), faces: faces.length, phoneScore, headAway: away });
          for (const e of events) emit(e.eventType, e.metadata, e.timestamp);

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
  }, [enabled, emit, webcamRequired]);

  // --- Browser / behavioural signals ---
  useEffect(() => {
    if (!enabled) return;

    // A blur followed by visibilitychange is one switch, not two
    function focusLost(type: string) {
      const now = Date.now();
      if (now - lastFocusLossRef.current < 1500) return;
      lastFocusLossRef.current = now;
      setTabSwitchCount((c) => c + 1);
      emit('TAB_SWITCH', { type });
    }
    const onVisibility = () => document.hidden && focusLost('visibility');
    const onBlur = () => !document.hidden && focusLost('blur');

    function onFullscreenChange() {
      const fs = !!document.fullscreenElement;
      setIsFullscreen(fs);
      if (!fs) emit('FULLSCREEN_EXIT');
    }

    function onClipboard(e: ClipboardEvent) {
      if (copyPasteBlocked) e.preventDefault();
      emit('COPY_PASTE', {
        action: e.type,
        blocked: copyPasteBlocked,
        ...(e.type === 'paste' && { textLength: e.clipboardData?.getData('text')?.length ?? 0 }),
      });
    }

    function onContextMenu(e: MouseEvent) {
      e.preventDefault();
      emit('CONTEXT_MENU');
    }

    function onKeyDown(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const devtools = e.key === 'F12' || (mod && e.shiftKey && ['i', 'j', 'c'].includes(k)) || (e.metaKey && e.altKey && ['i', 'j', 'c'].includes(k));
      const other = mod && ['u', 'p', 's'].includes(k);
      if (devtools || other) {
        e.preventDefault();
        emit('SHORTCUT_BLOCKED', { key: `${mod ? 'mod+' : ''}${e.shiftKey ? 'shift+' : ''}${e.key}` });
      }
    }

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let shrunk = false;
    function onResize() {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const small = window.innerWidth < window.screen.availWidth * 0.75 || window.innerHeight < window.screen.availHeight * 0.6;
        if (small && !shrunk) emit('WINDOW_RESIZE', { width: window.innerWidth, height: window.innerHeight });
        shrunk = small;
      }, 800);
    }

    // Window Management API: true when a second display is attached
    if ((window.screen as any).isExtended === true) emit('MULTI_SCREEN');

    setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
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
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('copy', onClipboard);
      document.removeEventListener('cut', onClipboard);
      document.removeEventListener('paste', onClipboard);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      if (resizeTimer) clearTimeout(resizeTimer);
    };
  }, [enabled, emit, copyPasteBlocked]);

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
    (window as any).__siegeProctoring = { perf, facesCount, phonesCount, headAway, webcamReady, modelsReady };
  }, [perf, facesCount, phonesCount, headAway, webcamReady, modelsReady]);

  const finish = useCallback(async () => {
    for (const e of trackerRef.current.flush(Date.now())) emit(e.eventType, e.metadata, e.timestamp);
    if (timingsRef.current.length) emit('PERF_SAMPLE', summariseTimings(timingsRef.current) as unknown as Record<string, unknown>);
    await flush().catch(() => undefined);
  }, [emit, flush]);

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
    finish,
  };
}
