"use client";

// Vision benchmark (developer tool, not linked from the app).
// Runs the exact proctoring detectors (face-api SSD MobileNet v1 + 68
// landmarks, COCO-SSD lite) on still images in this browser and reports
// per-frame latency and detected face counts. Images are copied from the
// face-api package by `npm run bench:assets` into public/bench-assets
// (gitignored). Driven headlessly by e2e/bench.spec.ts.

import { useEffect, useState } from 'react';
import { analyseFrame, getBackend, loadModels } from '@/hooks/useProctoring';

interface Case {
  name: string;
  src: string;
  crop?: [number, number, number, number];
  expectedFaces: number;
}

// Crops pick one face out of the multi-person demo photos.
const CASES: Case[] = [
  { name: 'single face A (crop)', src: '/bench-assets/sample6.jpg', crop: [1380, 200, 420, 480], expectedFaces: 1 },
  { name: 'single face B (crop)', src: '/bench-assets/sample6.jpg', crop: [200, 320, 420, 460], expectedFaces: 1 },
  { name: 'single face C (crop)', src: '/bench-assets/sample1.jpg', crop: [1380, 180, 420, 460], expectedFaces: 1 },
  { name: 'three people', src: '/bench-assets/sample1.jpg', expectedFaces: 3 },
  { name: 'four people', src: '/bench-assets/sample6.jpg', expectedFaces: 4 },
  { name: 'empty frame', src: '', expectedFaces: 0 },
];

const W = 640;
const H = 480;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function toCanvas(c: Case): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2b2b2b';
  ctx.fillRect(0, 0, W, H);
  if (!c.src) return canvas;
  const img = await loadImage(c.src);
  const [sx, sy, sw, sh] = c.crop ?? [0, 0, img.naturalWidth, img.naturalHeight];
  // letterbox into a 640x480 "webcam frame"
  const scale = Math.min(W / sw, H / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.drawImage(img, sx, sy, sw, sh, (W - dw) / 2, (H - dh) / 2, dw, dh);
  return canvas;
}

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};

export default function BenchPage() {
  const [result, setResult] = useState<unknown>(null);
  const [status, setStatus] = useState('loading models...');

  useEffect(() => {
    (async () => {
      const runs = Number(new URLSearchParams(window.location.search).get('runs') ?? 20);
      const t0 = performance.now();
      await loadModels();
      const modelLoadMs = Math.round(performance.now() - t0);
      const cases = [];
      const allTotals: number[] = [];
      for (const c of CASES) {
        setStatus(`running ${c.name}...`);
        const canvas = await toCanvas(c);
        for (let i = 0; i < 2; i++) await analyseFrame(canvas); // warm-up
        const face: number[] = [];
        const phone: number[] = [];
        const total: number[] = [];
        const counts: number[] = [];
        for (let i = 0; i < runs; i++) {
          const r = await analyseFrame(canvas);
          face.push(r.timing.faceMs);
          phone.push(r.timing.phoneMs);
          total.push(r.timing.totalMs);
          counts.push(r.faces.length);
        }
        allTotals.push(...total);
        cases.push({
          name: c.name,
          expectedFaces: c.expectedFaces,
          detectedFaces: counts[0],
          correct: counts.every((n) => n === c.expectedFaces),
          faceP50: pct(face, 0.5),
          phoneP50: pct(phone, 0.5),
          totalP50: pct(total, 0.5),
          totalP95: pct(total, 0.95),
        });
      }
      const out = {
        backend: getBackend(),
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency,
        runsPerCase: runs,
        modelLoadMs,
        overall: { frames: allTotals.length, p50: pct(allTotals, 0.5), p95: pct(allTotals, 0.95) },
        faceCountAccuracy: `${cases.filter((c) => c.correct).length}/${cases.length}`,
        cases,
      };
      setResult(out);
      setStatus('done');
    })().catch((err) => setStatus(`error: ${err?.message ?? err}`));
  }, []);

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>SIEGE vision benchmark</h1>
      <p id="bench-status">{status}</p>
      {result ? <pre id="bench-result">{JSON.stringify(result, null, 2)}</pre> : null}
    </main>
  );
}
