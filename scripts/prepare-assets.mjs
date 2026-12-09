#!/usr/bin/env node
// Prepares local, gitignored test assets:
//  * client/public/bench-assets/*.jpg  demo photos shipped with @vladmandic/face-api
//    (used by the /bench page)
//  * e2e/.assets/fake-webcam.y4m       a fake webcam clip for Chromium's
//    --use-file-for-fake-video-capture: one face, then four faces, then an
//    empty frame (needs ffmpeg; skipped if missing)
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const demo = path.join(root, 'node_modules/@vladmandic/face-api/demo');
const bench = path.join(root, 'client/public/bench-assets');
mkdirSync(bench, { recursive: true });
for (const f of ['sample1.jpg', 'sample6.jpg']) copyFileSync(path.join(demo, f), path.join(bench, f));
console.log(`copied bench images to ${bench}`);

const outDir = path.join(root, 'e2e/.assets');
const y4m = path.join(outDir, 'fake-webcam.y4m');
mkdirSync(outDir, { recursive: true });
if (existsSync(y4m)) {
  console.log(`exists: ${y4m}`);
} else {
  try {
    const img = path.join(demo, 'sample6.jpg');
    // 6 s single face (crop), 4 s four faces, 4 s empty; 320x240 @ 5 fps keeps the file ~6 MB
    const filter =
      '[0:v]crop=420:480:1380:200,scale=320:240:force_original_aspect_ratio=decrease,pad=320:240:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=5,trim=duration=6[a];' +
      '[1:v]scale=320:240:force_original_aspect_ratio=decrease,pad=320:240:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=5,trim=duration=4[b];' +
      'color=c=0x2b2b2b:s=320x240:r=5:d=4[c];[a][b][c]concat=n=3:v=1:a=0,format=yuv420p[v]';
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', img, '-loop', '1', '-i', img,
      '-filter_complex', filter, '-map', '[v]', '-t', '14', y4m]);
    console.log(`wrote ${y4m}`);
  } catch (err) {
    console.warn(`ffmpeg unavailable or failed (${err.message}); e2e will use Chromium's default fake camera`);
  }
}
