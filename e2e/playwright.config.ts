import { defineConfig } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Ports can be overridden; defaults stay out of the way of `npm run dev`.
const SERVER_PORT = process.env.E2E_SERVER_PORT || '41010';
const CLIENT_PORT = process.env.E2E_CLIENT_PORT || '41011';
const fakeVideo = path.join(__dirname, '.assets/fake-webcam.y4m');

export default defineConfig({
  testDir: '.',
  timeout: 180_000,
  workers: 1,
  reporter: [['list']],
  outputDir: path.join(__dirname, 'test-results'),
  use: {
    // PW_CHANNEL=chrome uses the installed Google Chrome instead of Playwright's Chromium
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
    baseURL: `http://localhost:${CLIENT_PORT}`,
    viewport: { width: 1400, height: 900 },
    permissions: ['camera'],
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        ...(fs.existsSync(fakeVideo) ? [`--use-file-for-fake-video-capture=${fakeVideo}`] : []),
        '--enable-unsafe-swiftshader',
      ],
    },
  },
  webServer: {
    // production build of the client + in-memory, seeded API
    command: `node scripts/dev.mjs --demo --prod`,
    cwd: path.join(__dirname, '..'),
    url: `http://localhost:${SERVER_PORT}/api/health`, // API listens only after seeding
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    env: { SERVER_PORT, CLIENT_PORT },
    stdout: 'pipe',
  },
});
