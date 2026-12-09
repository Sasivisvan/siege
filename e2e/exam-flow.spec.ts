// End-to-end: candidate takes the seeded exam in Chromium with a fake webcam
// (MCQ + sandboxed code + on-device AI proctoring), then the recruiter reviews
// the session's explainable risk score. Also checks the Safe Exam Browser gate.
import { test, expect, type Page } from '@playwright/test';

const PASSWORD = 'siege-demo-2026'; // seeded demo password (server/src/scripts/seed.ts)

async function loginAs(page: Page, email: string) {
  await page.goto('/login');
  const res = await page.evaluate(async ([email, password]) => {
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const body = await r.json();
    localStorage.setItem('siege_token', body.data.token);
    localStorage.setItem('siege_user', JSON.stringify(body.data.user));
    return body.data.token as string;
  }, [email, PASSWORD]);
  return res;
}

async function examIds(page: Page, token: string) {
  return page.evaluate(async (token) => {
    const r = await fetch('/api/classrooms', { headers: { authorization: `Bearer ${token}` } });
    const { data } = await r.json();
    const c = await fetch(`/api/classrooms/${data.classrooms[0].id}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.json());
    const exams = c.data.classroom.exams as Array<{ id: string; title: string }>;
    return {
      optional: exams.find((e) => !e.title.includes('required'))!.id,
      required: exams.find((e) => e.title.includes('required'))!.id,
    };
  }, token);
}

test('candidate takes a proctored exam and the reviewer sees the evidence', async ({ page }) => {
  page.on('pageerror', (err) => console.log('[pageerror]', err.message));
  page.on('console', (msg) => msg.type() === 'error' && console.log('[console.error]', msg.text()));
  const token = await loginAs(page, 'candidate@siege.dev');
  const ids = await examIds(page, token);

  // --- SEB-required exam is refused in a normal browser
  await page.goto(`/exam?id=${ids.required}`);
  await expect(page.getByTestId('seb-required')).toBeVisible();
  const launch = page.getByRole('link', { name: 'Launch in Safe Exam Browser' });
  await expect(launch).toHaveAttribute('href', new RegExp(`^seb://localhost:\\d+/api/seb/exams/${ids.required}/config.seb$`));

  // --- SEB-optional exam runs with in-browser proctoring
  await page.goto(`/exam?id=${ids.optional}`);
  await page.getByTestId('enter-fullscreen').click();
  await expect(page.getByTestId('exam-workspace')).toBeVisible();
  await expect(page.getByTestId('seb-badge')).toHaveText('Not in Safe Exam Browser');

  // Q1-Q4: multiple choice
  for (const answer of ['3NF', 'O(log n)', 'POST', '42']) {
    await page.getByText(answer, { exact: true }).click();
    await page.getByRole('button', { name: 'Next →' }).click();
  }

  // Q5: Two Sum in Python, run sample tests in the sandbox
  await page.getByTestId('language-select').selectOption('python');
  const solution = [
    'import json, sys',
    'lines = sys.stdin.read().strip().split("\\n")',
    'nums, target = json.loads(lines[0]), int(lines[1])',
    'seen = {}',
    'for i, x in enumerate(nums):',
    '    if target - x in seen:',
    '        print(json.dumps([seen[target - x], i]))',
    '        break',
    '    seen[x] = i',
  ].join('\n');
  await page.getByTestId('code-editor').fill(solution);
  await page.getByTestId('run-code').click();
  await expect(page.getByTestId('run-results')).toContainText('2/2 sample tests passed', { timeout: 30_000 });

  // A paste attempt is blocked and recorded
  await page.getByTestId('code-editor').focus();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'copied answer');
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });

  // Let the proctoring loop analyse webcam frames (models load in the browser).
  // The fake webcam clip loops: 6 s one face, 4 s four faces, 4 s empty.
  const facesSeen = new Set<number>();
  await expect.poll(
    async () => {
      const s = await page.evaluate(() => (window as any).__siegeProctoring);
      if (s?.modelsReady) facesSeen.add(s.facesCount);
      return s?.perf?.frames ?? 0;
    },
    { timeout: 120_000, intervals: [1000] }
  ).toBeGreaterThanOrEqual(20);
  console.log('face counts seen during the exam:', [...facesSeen].sort().join(','));
  const perf = await page.evaluate(() => (window as any).__siegeProctoring.perf);
  console.log('in-exam vision latency', JSON.stringify(perf));

  // Q6: leave brackets unanswered, submit
  await page.getByRole('button', { name: 'Next →' }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('submit-exam').click();
  await expect(page.getByTestId('exam-submitted')).toContainText('/ 90', { timeout: 60_000 });
  // 4 MCQs (20) + Two Sum (40, all 5 tests) = 60
  await expect(page.getByTestId('exam-submitted')).toContainText('60 / 90');

  // --- Reviewer
  await page.evaluate(() => localStorage.clear());
  await loginAs(page, 'recruiter@siege.dev');
  await page.goto('/dashboard/review');
  await page.getByTestId('session-table').getByText('Demo Candidate').click();
  await expect(page.getByTestId('risk-card')).toBeVisible();
  await expect(page.getByTestId('risk-breakdown')).toContainText('Not in Safe Exam Browser');
  await expect(page.getByTestId('risk-breakdown')).toContainText('Copy / paste');
  await expect(page.getByTestId('timeline')).toContainText('COPY_PASTE');
  console.log('reviewer risk breakdown:', (await page.getByTestId('risk-breakdown').innerText()).replace(/\n/g, ' | '));
  await page.screenshot({ path: test.info().outputPath('review-live-session.png'), fullPage: true });

  await page.getByRole('button', { name: 'Clear candidate' }).click();
  await expect(page.getByTestId('decision')).toContainText('Current: cleared');
});
