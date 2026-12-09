// ============================================
// SIEGE Server — Coding Question Grader
// ============================================
// Runs a submission against a question's test cases in the
// sandbox and returns per-test results plus a partial-credit
// score. Hidden tests are graded but their inputs/outputs are
// never sent back to the candidate.
// ============================================

import { runCode, type Language, type RunStatus } from './runner.js';

export interface TestCaseInput {
  input: string;
  expectedOutput: string;
  isHidden?: boolean;
}

export interface TestResult {
  index: number;
  hidden: boolean;
  passed: boolean;
  status: RunStatus | 'wrong_answer';
  durationMs: number;
  input?: string;
  expectedOutput?: string;
  actualOutput?: string;
  stderr?: string;
}

export interface GradeResult {
  passedCount: number;
  totalCount: number;
  score: number;
  results: TestResult[];
}

/** Trim trailing whitespace on every line and surrounding blank lines. */
export function normalizeOutput(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .trim();
}

/**
 * Compare program output with the expected output. Exact match after
 * whitespace normalisation, or, when both sides parse as JSON, structural
 * equality (so "[0, 1]" matches "[0,1]").
 */
export function outputsMatch(actual: string, expected: string): boolean {
  const a = normalizeOutput(actual);
  const e = normalizeOutput(expected);
  if (a === e) return true;
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(e));
  } catch {
    return false;
  }
}

/**
 * Grade code against test cases. Tests run sequentially (the runner also
 * enforces a global concurrency limit).
 *
 * @param includeHidden  false for the candidate's "Run" button, true at submit
 * @param redactHidden   strip inputs/outputs of hidden tests from the result
 */
export async function gradeCode(opts: {
  language: Language;
  code: string;
  testCases: TestCaseInput[];
  points: number;
  includeHidden: boolean;
  redactHidden?: boolean;
}): Promise<GradeResult> {
  const cases = opts.testCases
    // explicit copy: spreading a Mongoose subdocument loses its fields
    .map((tc, index) => ({ input: tc.input, expectedOutput: tc.expectedOutput, isHidden: !!tc.isHidden, index }))
    .filter((tc) => opts.includeHidden || !tc.isHidden);

  const results: TestResult[] = [];
  for (const tc of cases) {
    const run = await runCode({ language: opts.language, code: opts.code, stdin: tc.input });
    const passed = run.status === 'ok' && outputsMatch(run.stdout, tc.expectedOutput);
    const hidden = !!tc.isHidden;
    const redact = hidden && opts.redactHidden !== false;
    results.push({
      index: tc.index,
      hidden,
      passed,
      status: run.status === 'ok' && !passed ? 'wrong_answer' : run.status,
      durationMs: run.durationMs,
      ...(redact
        ? {}
        : {
            input: tc.input,
            expectedOutput: tc.expectedOutput,
            actualOutput: run.stdout.slice(0, 2000),
            stderr: run.stderr.slice(0, 1000),
          }),
    });
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const score = totalCount === 0 ? 0 : Math.round((opts.points * passedCount * 100) / totalCount) / 100;
  return { passedCount, totalCount, score, results };
}
