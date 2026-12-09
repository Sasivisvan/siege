<div align="center">

# SIEGE

### Secure online assessments: Safe Exam Browser lockdown, on-device AI proctoring, sandboxed code grading and an explainable risk score

[![CI](https://github.com/Sasivisvan/siege/actions/workflows/ci.yml/badge.svg)](https://github.com/Sasivisvan/siege/actions/workflows/ci.yml)

</div>

SIEGE runs timed MCQ and coding exams in the browser. It locks the exam down with [Safe Exam Browser](https://safeexambrowser.org) (SEB) when the exam requires it, watches the candidate with face, phone and head-pose detection that runs entirely in the browser, grades code against hidden tests in a sandbox, and gives reviewers a risk score that says exactly which evidence produced it. It was built for hackathon problem **PS-003** (AI-powered secure assessment and integrity platform) and then finished into a working product.

![Reviewer view of a live session recorded by the end-to-end test](docs/screenshots/review-live-session.png)

*The reviewer page for a session taken by the Playwright end-to-end test with a fake webcam: two "multiple faces" episodes, a blocked paste and "not in SEB" make up the 51.8% score; code was graded 5/5 against hidden tests.*

## What it does

| Area | What is implemented |
|---|---|
| **Exam authoring** | Recruiters create exams with MCQ / aptitude and coding questions (visible + hidden test cases, JavaScript and/or Python), bulk text and Excel import, scheduling, classrooms with join codes, and per-exam proctoring and SEB policy. |
| **Lockdown (SEB)** | Per exam `off` / `optional` / `required`. The server generates the `.seb` config (start URL, quit URL, URL allow-list, hashed quit password, no third-party apps, camera allowed), serves a `seb://` launch link, computes the SEB **Config Key**, and verifies `X-SafeExamBrowser-ConfigKeyHash`, `X-SafeExamBrowser-RequestHash` (Browser Exam Keys) and the SEB JavaScript API keys on every exam request. See [docs/safe-exam-browser.md](docs/safe-exam-browser.md). |
| **AI proctoring (in the browser)** | face-api.js SSD MobileNet v1 + 68-point landmarks (face count, head pose against a per-candidate baseline) and COCO-SSD (phones), about one frame per second on WebGL. Detections go through a debounced episode tracker, so the server receives "face missing for 12 s", not 12 noisy frames. No video leaves the device. |
| **Behavioural telemetry** | Tab / window switches, fullscreen exits, copy / cut / paste, context menu, devtools / print / save shortcuts, window shrinking (split screen), extended displays, camera loss, keystroke rhythm. Batched, HMAC-SHA256 signed per session, rate limited; a heartbeat monitor locks sessions whose telemetry goes silent. |
| **Code evaluation** | JavaScript (Node permission model) and Python (rlimits + audit hook) in separate locked-down processes with timeouts, output caps and an empty environment. "Run sample tests" for candidates; hidden tests and partial credit at submit. See [docs/sandbox.md](docs/sandbox.md). |
| **Explainable risk score** | Each signal saturates (`cap · (1 − e^(−evidence/scale))`, where evidence is a count or episode seconds), signals combine as a noisy-OR, hard violations force 100, and the score is split back into additive per-signal points with plain-language evidence. Computed on the server from raw events only. |
| **Reviewer dashboard** | Queue sorted by risk with SEB status and decision, session page with the score breakdown, event timeline, answers with sandbox results and code similarity, lock / unlock and a recorded human decision (cleared / violation confirmed). |
| **Plagiarism** | Normalised-token similarity between coding submissions (identifiers / literals abstracted, token 3-grams + token edit distance), shown on the session page. |

## Architecture

```mermaid
flowchart LR
  subgraph Candidate machine
    SEB[Safe Exam Browser<br/>kiosk, optional or required] --> UI
    UI[Next.js exam UI] --> V[On-device vision<br/>face-api.js + COCO-SSD<br/>TensorFlow.js WebGL]
    V --> EP[Episode tracker<br/>debounce + durations]
    UI --> B[Browser and behaviour signals]
    EP --> Q[Telemetry queue<br/>HMAC-SHA256 signed]
    B --> Q
  end

  UI -- "same-origin /api (Next route proxy)" --> API
  Q -- "POST /api/telemetry every 10 s" --> API

  subgraph Server
    API[Express API<br/>JWT, rate limits] --> G[SEB guard<br/>Config Key / BEK / JS API]
    API --> SB[Code sandbox<br/>Node permission model / Python audit hook]
    API --> R[Risk engine<br/>ai/risk-engine]
    API --> HB[Heartbeat monitor]
    API --> PL[Plagiarism]
    API --> DB[(MongoDB)]
  end

  API --> RV[Reviewer dashboard<br/>risk breakdown, timeline, decision]
```

- `ai/` holds the dependency-free logic shared by both sides: the risk engine (server-authoritative scoring), the episode tracker and head-pose estimator (used by the browser), and the plagiarism detector.
- The browser only reports events. The server recomputes the score from raw events on every batch, so a tampered client cannot lower its own score; a bad HMAC is itself a hard violation.
- The Next.js app proxies `/api/*` to Express at runtime. One origin means no CORS, and it is the URL Safe Exam Browser hashes into its request headers.

## Quickstart

Requirements: Node 22+ (tested on 26), Python 3 (for Python submissions), npm. MongoDB is optional: `npm run demo` starts an in-memory one.

```bash
git clone https://github.com/Sasivisvan/siege.git
cd siege
npm install
npm run demo          # in-memory MongoDB + seeded demo data
# app: http://localhost:3000   api: http://localhost:5000/api/health
```

Demo accounts (password `siege-demo-2026`, defined in `server/src/scripts/seed.ts`):

| Account | Use it to |
|---|---|
| `recruiter@siege.dev` | open **Integrity Review**: five seeded sessions (honest and scripted cheating) with scores and timelines; create exams |
| `candidate@siege.dev` | take **Placement Screening** (SEB optional, webcam proctoring) or see the SEB gate on **Proctored Final (SEB required)** |

Other commands:

```bash
npm run dev                         # API + app with watch mode; uses server/.env (MONGODB_URI etc.)
SERVER_PORT=41000 CLIENT_PORT=41001 npm run demo   # custom ports
npm test                            # ai (vitest) + server (jest, supertest, in-memory MongoDB)
npm run typecheck                   # server, client, ai
npm run eval:risk                   # risk score on 270 scripted sessions -> docs/results/risk_eval.md
npm run test:e2e                    # Playwright: build, start demo, candidate + reviewer flow with a fake webcam
npm run bench:vision                # Playwright: per-frame detector latency -> docs/results/vision_bench.json
```

`test:e2e` and `bench:vision` need Playwright's Chromium (`npx playwright install chromium`), or set `PW_CHANNEL=chrome` to use an installed Google Chrome. `scripts/prepare-assets.mjs` builds the fake webcam clip with ffmpeg if it is installed.

Testing with a real Safe Exam Browser is a manual step; see [docs/safe-exam-browser.md](docs/safe-exam-browser.md#manual-test-with-a-real-safe-exam-browser).

## Results

All numbers below come from runs in this repository; how each was produced is stated next to it.

**Risk score on scripted sessions** (`npm run eval:risk`, seed 7): 270 sessions from 9 behaviour profiles (3 honest, 6 cheating), each sent through the real API (start exam, HMAC-signed telemetry batches, reviewer risk endpoint). Full table: [docs/results/risk_eval.md](docs/results/risk_eval.md).

| | Honest scripts (90) | Suspicious scripts (180) |
|---|---|---|
| Flagged for review (score >= 40) | 3 (3.3%) | 180 (100%) |
| Flagged at score >= 60 | 1 | 63 |
| Mean score | 6.9 / 20.3 / 23.5 by profile | 52.0 to 71.3 by profile |

- ROC AUC 0.981. The hackathon version's additive weights, applied to the same events, give AUC 0.877, and put 72 of the 90 honest sessions at 60 or above (11 at 100), because repeated low-grade noise (a few glances away) added up without limit.
- The 3 honest sessions above 40 are all from the "bad lighting" profile, where a dim room drops the face and occasionally produces a low-confidence phone detection.
- These are hand-written behaviour scripts with random variation, not recordings of real candidates. They show how the scoring behaves on the patterns they encode, not real-world accuracy, and the review threshold (40) was chosen on them.

**In-browser detection latency**, end-to-end test (`npm run test:e2e`, headless Chrome 158, WebGL backend, Apple M1 with 8 GB, fake 320x240 webcam): 144.6 ms per analysed frame at the median (face + landmarks 102.2 ms, phone 41.4 ms), 239.8 ms at p95, over 20 frames after 3 warm-up frames. The fake clip (one face, then four, then none) produced face counts 0, 1 and 4, and the reviewer page showed two "multiple faces" episodes (6 s in total).

**Detector benchmark on still frames** (`npm run bench:vision`, same machine and browser, 640x480 frames built from the face-api demo photos, 20 timed runs per case after 2 warm-up runs):

| Frame | Faces expected / detected | Total ms p50 (face + phone) | p95 |
|---|---|---|---|
| single face (3 different crops) | 1 / 1 (all 3) | 92.3 to 106.9 | 104.5 to 132.1 |
| three people | 3 / 3 | 125.3 (91.3 + 33.3) | 137.7 |
| four people | 4 / 4 | 125.5 (95.7 + 28.8) | 140.5 |
| empty frame | 0 / 0 | 86.3 | 100.7 |

Over all 120 timed frames: 102.3 ms p50, 135.6 ms p95, so at one analysed frame per second the detectors are busy for about 10% of each second on this machine. Face counts were correct in all 6 cases and all 120 runs. Cold model loading took 34.9 s in this run (models served by the local Next server while other jobs were using the machine); it happens once per page load. Raw output: [docs/results/vision_bench.json](docs/results/vision_bench.json). Six frames is a smoke test of the pipeline, not an accuracy study.

**Server**: telemetry batch round trip (HMAC verification, insert, full risk recompute from all events) 7.3 ms median, 77.9 ms p95 over 503 batches, in-process with an in-memory MongoDB, from `npm run eval:risk` (an earlier run on a less busy machine gave 4.9 ms and 20.6 ms).

**Tests**: 29 ai unit tests (vitest), 44 server tests (jest: SEB hashing, sandbox escapes, risk engine, full API flow incl. SEB gate), 1 Playwright end-to-end flow. All pass locally; CI runs the same commands.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Lockdown | Safe Exam Browser (`.seb` plist, Config Key, BEK, JS API) | Open-source, widely deployed kiosk browser; does what a web page cannot (block other apps, app switching, screen sharing). |
| Frontend | Next.js 15, React 19, TypeScript | App Router pages, and a runtime API proxy route for a single origin. |
| Vision | TensorFlow.js (WebGL), face-api.js SSD MobileNet v1 + 68 landmarks, COCO-SSD lite MobileNet v2 | Runs on the candidate's device, so no video is uploaded; SSD MobileNet handles low light better than the tiny face detector. |
| API | Express 4, express-validator, helmet, express-rate-limit, JWT | Small, well understood, easy to test with supertest. |
| Database | MongoDB (Mongoose), mongodb-memory-server for demo and tests | Event-shaped data; in-memory server gives a zero-setup demo and hermetic tests. |
| Sandbox | Node `--permission`, Python audit hooks + rlimits | No container runtime needed for the demo; a container backend can replace `runCode` for production. |
| Tests | vitest, jest + ts-jest + supertest, Playwright (fake media stream) | Unit, API and real-browser coverage. |
| CI | GitHub Actions | Typecheck, unit + API tests, risk eval smoke run, build, Playwright e2e. |

## Project structure

```
siege/
├── ai/                       shared logic (no dependencies)
│   ├── risk-engine/          signal table, scorer (noisy-OR + attribution), explainer
│   ├── client-vision/        episode tracker, head pose, face-api wrappers
│   ├── plagiarism/           normalised-token similarity
│   └── tests/                vitest
├── server/                   Express API
│   ├── src/routes/           auth, exams, submissions (+ /run), telemetry, sessions (review), seb, ...
│   ├── src/services/seb/     Config Key, request hashes, .seb generation, guard
│   ├── src/services/sandbox/ process sandbox + grader
│   ├── src/sim/              scripted behaviour profiles + risk evaluation
│   ├── src/scripts/seed.ts   demo data
│   └── tests/                jest + supertest
├── client/                   Next.js app
│   ├── src/app/              exam, dashboard/review, exams/create, bench, api proxy
│   ├── src/hooks/            useProctoring (vision + telemetry)
│   └── src/lib/              api client, SEB JS API, HMAC, telemetry queue
├── e2e/                      Playwright e2e + vision benchmark
├── scripts/                  dev/demo launcher, test asset preparation
└── docs/                     SEB, sandbox, results, screenshots, original design docs
```

## Limitations

- A browser cannot see the room. SEB blocks other software on the exam machine; a phone or a helper off camera can still go unnoticed.
- Head pose is a landmark-geometry proxy, not gaze tracking.
- The sandbox is process-level. Run it in containers or microVMs for open, high-stakes use (see [docs/sandbox.md](docs/sandbox.md)).
- The SEB integration follows the published spec and is covered by tests, but has not yet been tried with a real SEB installation.
- The risk evaluation uses scripted sessions; it needs real, consented exam data before the threshold can be trusted.

## Team

Built by a team of three for PS-003. Git history: Sasi Visvan wrote the AI module (`ai/`: face detection, liveness, phone detection, risk scorer, plagiarism detector and their tests), the in-browser proctoring pipeline (`useProctoring`: face-api SSD MobileNet + COCO-SSD integration, overlay, low-light fixes) and the exam workspace UI; the original server and client scaffolding came from teammates (Kathinking, mallavaramrahulreddy). The post-hackathon work described above (SEB lockdown, sandbox, risk engine v2, reviewer dashboard, tests, CI) is in the commits from December 2026.

## Documentation

| Document | Description |
|---|---|
| [Safe Exam Browser](docs/safe-exam-browser.md) | Policy modes, key verification, manual test steps |
| [Code sandbox](docs/sandbox.md) | Isolation controls and limits |
| [Risk evaluation](docs/results/risk_eval.md) | Scripted-session results |
| [Features research](docs/research/features.md) | Competitor analysis and feature inventory |
| [Architecture plan](docs/architecture/plan.md) | Original design per developer |
| [System design](docs/architecture/system-design.md) | Original end-to-end design |
| [API docs](docs/api/README.md) | Original API notes |
| [Contributing](CONTRIBUTING.md) | Team workflow |
| [Problem statement](docs/problem_statement.png) | PS-003 brief |
