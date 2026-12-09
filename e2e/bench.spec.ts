// Vision latency benchmark in headless Chromium: runs the proctoring
// detectors on still frames via the /bench page and saves the numbers.
// Run with: npm run bench:vision
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('vision benchmark', async ({ page }) => {
  test.skip(!process.env.SIEGE_BENCH, 'set SIEGE_BENCH=1 to run the benchmark');
  await page.goto('/bench?runs=20');
  await expect(page.locator('#bench-status')).toHaveText('done', { timeout: 170_000 });
  const result = JSON.parse((await page.locator('#bench-result').textContent()) ?? '{}');
  result.measuredAt = new Date().toISOString();
  result.harness = 'Playwright headless Chromium on the developer machine (see README for hardware)';
  const out = path.join(__dirname, '..', 'docs', 'results', 'vision_bench.json');
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
});
