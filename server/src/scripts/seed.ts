// ============================================
// SIEGE — Demo data seed
// ============================================
// Creates demo accounts, a classroom, two exams (MCQ +
// sandbox-graded coding; one with Safe Exam Browser
// optional, one with SEB required) and five finished
// candidate sessions with scripted telemetry so the
// reviewer dashboard has something to review.
//
//   npm run seed            (against MONGODB_URI)
//   SEED_ON_START=true npm run dev   (in-memory demo)
//
// Development only: refuses to run in production and
// deletes existing users/exams/sessions first.
//
// Demo accounts (all use DEMO_PASSWORD below):
//   recruiter@siege.dev   recruiter / reviewer
//   candidate@siege.dev   candidate with no session yet (use for the live demo)
//   asha@siege.dev, ravi@siege.dev, meera@siege.dev,
//   karthik@siege.dev, divya@siege.dev   simulated finished sessions
// ============================================

import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Exam } from '../models/Exam.js';
import { Classroom } from '../models/Classroom.js';
import { Session } from '../models/Session.js';
import { Submission } from '../models/Submission.js';
import { TelemetryEvent } from '../models/TelemetryEvent.js';
import { submitExamSession } from '../services/examService.js';
import { recalculateSessionRisk } from '../services/riskEngine.js';
import { generateSession, makeRng, type ProfileName } from '../sim/scenarios.js';

export const DEMO_PASSWORD = 'siege-demo-2026';

const TWO_SUM_JS = `const lines = require('fs').readFileSync(0, 'utf8').trim().split('\\n');
const nums = JSON.parse(lines[0]);
const target = Number(lines[1]);
const seen = new Map();
for (let i = 0; i < nums.length; i++) {
  if (seen.has(target - nums[i])) { console.log(JSON.stringify([seen.get(target - nums[i]), i])); break; }
  seen.set(nums[i], i);
}
`;

const TWO_SUM_PY = `import json, sys
lines = sys.stdin.read().strip().split("\\n")
nums, target = json.loads(lines[0]), int(lines[1])
seen = {}
for i, x in enumerate(nums):
    if target - x in seen:
        print(json.dumps([seen[target - x], i]))
        break
    seen[x] = i
`;

const TWO_SUM_BRUTE_WRONG_PY = `import json, sys
lines = sys.stdin.read().strip().split("\\n")
nums, target = json.loads(lines[0]), int(lines[1])
# off-by-one: never checks the last element
for i in range(len(nums) - 1):
    for j in range(i + 1, len(nums) - 1):
        if nums[i] + nums[j] == target:
            print(json.dumps([i, j]))
`;

const BRACKETS_JS = `const s = require('fs').readFileSync(0, 'utf8').trim();
const pairs = { ')': '(', ']': '[', '}': '{' };
const stack = [];
let ok = true;
for (const c of s) {
  if ('([{'.includes(c)) stack.push(c);
  else if (c in pairs) { if (stack.pop() !== pairs[c]) { ok = false; break; } }
}
console.log(ok && stack.length === 0 ? 'true' : 'false');
`;

const BRACKETS_PY = `s = input().strip()
pairs = {")": "(", "]": "[", "}": "{"}
stack = []
ok = True
for c in s:
    if c in "([{":
        stack.append(c)
    elif c in pairs:
        if not stack or stack.pop() != pairs[c]:
            ok = False
            break
print("true" if ok and not stack else "false")
`;

const BRACKETS_COUNT_ONLY_JS = `const s = require('fs').readFileSync(0, 'utf8').trim();
// counts only, ignores order and bracket type
let open = 0;
for (const c of s) { if ('([{'.includes(c)) open++; else if (')]}'.includes(c)) open--; }
console.log(open === 0 ? 'true' : 'false');
`;

function screeningExamQuestions() {
  return [
    {
      type: 'mcq', title: 'Normal forms', topic: 'DBMS', difficulty: 'easy', points: 5,
      description: 'Which normal form removes transitive dependencies of non-key attributes on the primary key?',
      options: ['1NF', '2NF', '3NF', '4NF'], correctOption: 2,
    },
    {
      type: 'mcq', title: 'Binary search complexity', topic: 'Algorithms', difficulty: 'easy', points: 5,
      description: 'What is the worst-case time complexity of binary search on a sorted array of n elements?',
      options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'], correctOption: 1,
    },
    {
      type: 'mcq', title: 'Idempotent HTTP methods', topic: 'Web', difficulty: 'medium', points: 5,
      description: 'Which HTTP method is NOT idempotent by definition?',
      options: ['GET', 'PUT', 'DELETE', 'POST'], correctOption: 3,
    },
    {
      type: 'aptitude', title: 'Number series', topic: 'Aptitude', difficulty: 'easy', points: 5,
      description: 'Find the next number in the series: 2, 6, 12, 20, 30, ...',
      options: ['40', '42', '44', '48'], correctOption: 1,
    },
    {
      type: 'coding', title: 'Two Sum', topic: 'Arrays', difficulty: 'medium', points: 40,
      description:
        'Read a JSON array of integers on the first line and a target integer on the second line. ' +
        'Print the indices [i, j] (i < j) of the two numbers that add up to the target, as a JSON array. ' +
        'Exactly one answer exists.',
      languages: ['javascript', 'python'],
      starterCode: {
        javascript: "const lines = require('fs').readFileSync(0, 'utf8').trim().split('\\n');\nconst nums = JSON.parse(lines[0]);\nconst target = Number(lines[1]);\n// print JSON.stringify([i, j])\n",
        python: 'import json, sys\nlines = sys.stdin.read().strip().split("\\n")\nnums, target = json.loads(lines[0]), int(lines[1])\n# print(json.dumps([i, j]))\n',
      },
      testCases: [
        { input: '[2,7,11,15]\n9', expectedOutput: '[0,1]', isHidden: false },
        { input: '[3,2,4]\n6', expectedOutput: '[1,2]', isHidden: false },
        { input: '[3,3]\n6', expectedOutput: '[0,1]', isHidden: true },
        { input: '[-1,-2,-3,-4,-5]\n-8', expectedOutput: '[2,4]', isHidden: true },
        { input: '[1,5,9,13,2]\n15', expectedOutput: '[3,4]', isHidden: true },
      ],
    },
    {
      type: 'coding', title: 'Balanced brackets', topic: 'Stacks', difficulty: 'easy', points: 30,
      description: 'Read one line containing brackets ()[]{} and other characters. Print true if every bracket is closed in the right order, otherwise false.',
      languages: ['javascript', 'python'],
      starterCode: {
        javascript: "const s = require('fs').readFileSync(0, 'utf8').trim();\n",
        python: 's = input().strip()\n',
      },
      testCases: [
        { input: '([]{})', expectedOutput: 'true', isHidden: false },
        { input: '([)]', expectedOutput: 'false', isHidden: false },
        { input: 'a(b[c]d)e', expectedOutput: 'true', isHidden: true },
        { input: '(((', expectedOutput: 'false', isHidden: true },
        { input: ')(', expectedOutput: 'false', isHidden: true },
      ],
    },
  ];
}

interface SimCandidate {
  name: string;
  email: string;
  profile: ProfileName;
  mcq: number[]; // selected option per MCQ/aptitude question
  twoSum?: { language: 'javascript' | 'python'; code: string };
  brackets?: { language: 'javascript' | 'python'; code: string };
  seb: 'verified' | 'absent';
}

const SIM_CANDIDATES: SimCandidate[] = [
  { name: 'Asha Raman', email: 'asha@siege.dev', profile: 'honest_calm', mcq: [2, 1, 3, 1],
    twoSum: { language: 'python', code: TWO_SUM_PY }, brackets: { language: 'python', code: BRACKETS_PY }, seb: 'verified' },
  { name: 'Ravi Kumar', email: 'ravi@siege.dev', profile: 'honest_fidgety', mcq: [2, 1, 0, 1],
    twoSum: { language: 'javascript', code: TWO_SUM_JS }, brackets: { language: 'javascript', code: BRACKETS_COUNT_ONLY_JS }, seb: 'verified' },
  { name: 'Meera Nair', email: 'meera@siege.dev', profile: 'phone_user', mcq: [2, 1, 3, 1],
    twoSum: { language: 'python', code: TWO_SUM_BRUTE_WRONG_PY }, brackets: { language: 'javascript', code: BRACKETS_JS }, seb: 'absent' },
  { name: 'Karthik S', email: 'karthik@siege.dev', profile: 'helper_in_room', mcq: [2, 1, 3, 1],
    twoSum: { language: 'javascript', code: TWO_SUM_JS }, brackets: { language: 'python', code: BRACKETS_PY }, seb: 'absent' },
  { name: 'Divya P', email: 'divya@siege.dev', profile: 'copy_paster', mcq: [1, 1, 3, 0],
    twoSum: { language: 'javascript', code: TWO_SUM_JS }, seb: 'verified' },
];

export async function seedDemoData(opts: { log?: boolean } = {}) {
  const log = opts.log ? console.log : () => undefined;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Seed script cannot be run in production.');
  }
  // The seed wipes users/exams/sessions. Only allow it on an in-memory or local
  // database unless explicitly overridden.
  const uri = mongoose.connection.host ?? '';
  const local = ['localhost', '127.0.0.1', '::1', 'mongo'].includes(uri) || process.env.MONGODB_URI === 'memory';
  if (!local && process.env.SEED_ALLOW_REMOTE !== 'true') {
    throw new Error(`Refusing to seed (and wipe) a non-local database (${uri}). Set SEED_ALLOW_REMOTE=true to override.`);
  }

  await Promise.all([
    User.deleteMany({}), Exam.deleteMany({}), Classroom.deleteMany({}),
    Session.deleteMany({}), Submission.deleteMany({}), TelemetryEvent.deleteMany({}),
  ]);

  const recruiter = await User.create({
    email: 'recruiter@siege.dev', password: DEMO_PASSWORD, name: 'Demo Recruiter', role: 'recruiter',
  });
  const liveCandidate = await User.create({
    email: 'candidate@siege.dev', password: DEMO_PASSWORD, name: 'Demo Candidate', role: 'candidate',
  });
  const simUsers = [];
  for (const c of SIM_CANDIDATES) {
    simUsers.push(await User.create({ email: c.email, password: DEMO_PASSWORD, name: c.name, role: 'candidate' }));
  }

  const screening = await Exam.create({
    title: 'Placement Screening: DSA & CS Fundamentals',
    description: 'Four MCQs and two coding problems (JavaScript or Python, graded in a sandbox against hidden tests). Webcam proctoring is on; Safe Exam Browser is recommended.',
    duration: 45,
    createdBy: recruiter._id,
    isPublished: true,
    settings: {
      webcamRequired: true, fullscreenRequired: true, copyPasteBlocked: true, tabSwitchLimit: 3,
      randomizeQuestions: false, showRiskToCandidate: true,
      seb: { mode: 'optional', allowedUrls: [], browserExamKeys: [] },
    },
    questions: screeningExamQuestions(),
  });

  const lockedDown = await Exam.create({
    title: 'Proctored Final (Safe Exam Browser required)',
    description: 'Same format, but the exam API refuses any request that does not carry valid Safe Exam Browser keys.',
    duration: 30,
    createdBy: recruiter._id,
    isPublished: true,
    settings: {
      webcamRequired: true, fullscreenRequired: true, copyPasteBlocked: true, tabSwitchLimit: 3,
      randomizeQuestions: false, showRiskToCandidate: false,
      seb: { mode: 'required', allowedUrls: [], browserExamKeys: [] },
    },
    questions: screeningExamQuestions().slice(1, 5),
  });

  await Classroom.create({
    name: 'Campus Placement Drive 2026 (demo)',
    joinCode: 'DEMO26',
    teacher: recruiter._id,
    students: [liveCandidate._id, ...simUsers.map((u) => u._id)],
    exams: [screening._id, lockedDown._id],
  });

  // --- Simulated finished sessions ---
  const rng = makeRng(2026);
  const mcqQuestions = screening.questions.filter((q) => q.type === 'mcq' || q.type === 'aptitude');
  const twoSumQ = screening.questions.find((q) => q.title === 'Two Sum')!;
  const bracketsQ = screening.questions.find((q) => q.title === 'Balanced brackets')!;

  for (let i = 0; i < SIM_CANDIDATES.length; i++) {
    const c = SIM_CANDIDATES[i];
    const user = simUsers[i];
    const startedAt = new Date(Date.now() - (6 - i) * 3600_000);
    const session = await Session.create({
      examId: screening._id,
      candidateId: user._id,
      startedAt,
      lastHeartbeat: startedAt,
      hmacSecret: 'seeded-session',
      seb: {
        mode: 'optional',
        detected: c.seb === 'verified',
        verified: c.seb === 'verified',
        method: c.seb === 'verified' ? 'js-api' : null,
        version: c.seb === 'verified' ? '3.4 (simulated)' : undefined,
        checkedAt: startedAt,
      },
    });

    for (let q = 0; q < mcqQuestions.length; q++) {
      await Submission.create({ sessionId: session._id, questionId: mcqQuestions[q]._id, selectedOption: c.mcq[q] });
    }
    if (c.twoSum) await Submission.create({ sessionId: session._id, questionId: twoSumQ._id, ...c.twoSum });
    if (c.brackets) await Submission.create({ sessionId: session._id, questionId: bracketsQ._id, ...c.brackets });

    const events: Array<{ eventType: string; timestamp: number; metadata: Record<string, unknown> }> = generateSession(c.profile, rng, startedAt.getTime(), 45).map((e) => ({
      ...e,
      metadata: { ...e.metadata, simulated: true },
    }));
    events.push({
      eventType: c.seb === 'verified' ? 'SEB_VERIFIED' : 'SEB_ABSENT',
      timestamp: startedAt.getTime(),
      metadata: { simulated: true, mode: 'optional' },
    });
    await TelemetryEvent.insertMany(
      events.map((e) => ({ ...e, sessionId: session._id, candidateId: user._id, examId: screening._id }))
    );

    await submitExamSession(session._id.toString(), user._id.toString());
    await Session.updateOne({ _id: session._id }, { endedAt: new Date(startedAt.getTime() + 42 * 60_000) });
    const risk = await recalculateSessionRisk(session._id.toString());
    log(`   ${c.name.padEnd(12)} ${c.profile.padEnd(16)} risk ${String(risk.totalRisk).padStart(5)} (${risk.level})`);
  }

  log('✅ Demo data seeded.');
  log(`   Recruiter: recruiter@siege.dev   Candidate: candidate@siege.dev   Password: ${DEMO_PASSWORD}`);
  log(`   Classroom join code: DEMO26`);
  log(`   Exams: ${screening._id} (SEB optional), ${lockedDown._id} (SEB required)`);
  return { recruiter, liveCandidate, screening, lockedDown };
}

// CLI entry: `npm run seed`
if (require.main === module) {
  (async () => {
    const { env } = await import('../config/env.js');
    const { connectDB, disconnectDB } = await import('../config/db.js');
    if (env.MONGODB_URI === 'memory') {
      console.error('MONGODB_URI=memory: nothing would persist. Use SEED_ON_START=true npm run dev instead.');
      process.exit(1);
    }
    await connectDB();
    await seedDemoData({ log: true });
    await disconnectDB();
    await mongoose.disconnect();
  })().catch((err) => {
    console.error('Error during seeding:', err);
    process.exit(1);
  });
}
