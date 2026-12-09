<div align="center">

# SIEGE

### Secure online assessments: Safe Exam Browser lockdown, on-device AI proctoring, sandboxed code grading and an explainable risk score

[![CI](https://github.com/Sasivisvan/siege/actions/workflows/ci.yml/badge.svg)](https://github.com/Sasivisvan/siege/actions/workflows/ci.yml)

</div>

SIEGE runs timed MCQ and coding exams in the browser. It locks the exam down with [Safe Exam Browser](https://safeexambrowser.org) (SEB) when the exam requires it, watches the candidate with face, phone and head-pose detection that runs entirely in the browser, grades code against hidden tests in a sandbox, and gives reviewers a risk score that says exactly which evidence produced it. It was built for hackathon problem **PS-003** (AI-powered secure assessment and integrity platform) and then finished into a working product.

![Reviewer view of a live session recorded by the end-to-end test](docs/screenshots/review-live-session.png)

*The reviewer page for a session taken by the Playwright end-to-end test with a fake webcam: two "multiple faces" episodes, a blocked paste and "not in SEB" make up the 51.8% score (screenshot taken with the earlier v2 model); code was graded 5/5 against hidden tests.*

## What it does

| Area | What is implemented |
|---|---|
| **Exam authoring** | Recruiters create exams with MCQ / aptitude and coding questions (visible + hidden test cases, JavaScript and/or Python), bulk text and Excel import, scheduling, classrooms with join codes, and per-exam proctoring and SEB policy. |
| **Lockdown (SEB)** | Per exam `off` / `optional` / `required`. The server generates the `.seb` config (start URL, quit URL, URL allow-list, hashed quit password, no third-party apps, camera allowed), serves a `seb://` launch link, computes the SEB **Config Key**, and verifies `X-SafeExamBrowser-ConfigKeyHash`, `X-SafeExamBrowser-RequestHash` (Browser Exam Keys) and the SEB JavaScript API keys on every exam request. See [docs/safe-exam-browser.md](docs/safe-exam-browser.md). |
| **AI proctoring (in the browser)** | face-api.js SSD MobileNet v1 + 68-point landmarks (face count, head pose and its direction, down / up / side, against a per-candidate baseline), COCO-SSD (phones) and mean frame brightness, about one frame per second on WebGL. Detections go through a debounced episode tracker, so the server receives "face missing for 12 s", not 12 noisy frames. The first frames are an environment check: a dark image prompts the candidate to turn on a light, and camera evidence recorded in low light is marked as such. No video leaves the device. |
| **Behavioural telemetry** | Tab switches (page hidden) vs focus-only blurs, time away, fullscreen exits, copy / cut / paste (length, and whether a pasted text was copied inside the exam, by fingerprint only), context menu, devtools / print / save shortcuts, window shrinking (split screen), extended displays, camera loss, keystroke rhythm. The derivation code lives in `ai/` and is shared with the session simulator. Batched, HMAC-SHA256 signed per session, rate limited; a heartbeat monitor locks sessions whose telemetry goes silent. |
| **Code evaluation** | JavaScript (Node permission model) and Python (rlimits + audit hook) in separate locked-down processes with timeouts, output caps and an empty environment. "Run sample tests" for candidates; hidden tests and partial credit at submit. See [docs/sandbox.md](docs/sandbox.md). |
| **Explainable risk score (model v3)** | Each signal saturates (`cap · (1 − e^(−evidence/scale))`, where evidence is a count, episode seconds or a weighted count), signals combine as a noisy-OR, hard violations force 100, and the score is split back into additive per-signal points with plain-language evidence. v3 separates page-hidden tab switches from focus-only blurs and long outside pastes from copies, counts glances away per glance by direction, and does not score camera evidence recorded in low light: it lists it and raises a "degraded evidence" flag for the reviewer instead. Computed on the server from raw events only. |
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

- `ai/` holds the dependency-free logic shared by both sides: the risk engine (server-authoritative scoring), the client derivation code (episode tracker, head pose, brightness, browser and keystroke signals) used by the browser and by the session simulator, and the plagiarism detector.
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
npm run eval:risk                   # risk score on every registered scripted set (v3, v2, v1), drift check
npm run eval:set -- <name>          # score one set (server/src/sim/sets/<name>.ts)
npm run sim:check -- <name>         # render a set without scoring it (for held-out writers)
npm run eval:risk:update            # rewrite docs/results/expected/<set>.json after a deliberate change (review the diff)
npm run test:e2e                    # Playwright: build, start demo, candidate + reviewer flow with a fake webcam
npm run bench:vision                # Playwright: per-frame detector latency -> docs/results/vision_bench.json
```

`test:e2e` and `bench:vision` need Playwright's Chromium (`npx playwright install chromium`), or set `PW_CHANNEL=chrome` to use an installed Google Chrome. `scripts/prepare-assets.mjs` builds the fake webcam clip with ffmpeg if it is installed.

Testing with a real Safe Exam Browser is a manual step; see [docs/safe-exam-browser.md](docs/safe-exam-browser.md#manual-test-with-a-real-safe-exam-browser).

## Results

All numbers below come from runs in this repository; how each was produced is stated next to it.

**Risk score on scripted sessions** (`npm run eval:risk`). Every registered set of scripted sessions is rendered by the raw-behaviour simulator through the client's own derivation code, then sent through the real API (start exam, HMAC-signed telemetry batches, reviewer risk endpoint; the server scores with v3). The frozen v2 scorer and the hackathon v1 weights score the same stored events. The command fails if any number differs from `docs/results/expected/<set>.json`, or if any value in the v2-era record [risk_eval_expected.json](docs/results/expected/risk_eval_expected.json) (commit `9617f1f`) no longer reproduces. All sessions are hand-written behaviour scripts with random variation, not real candidates.

> **Blind result: v3 scores ROC AUC 0.552 [0.502 to 0.595] on a set it never saw.** The blind held-out set was written by an AI agent (Claude) that had not seen the model, the earlier sets or their results, following [docs/HELDOUT_SPEC.md](docs/HELDOUT_SPEC.md) after the v3 freeze (commit `717f89a`). The set was committed and pushed before it was scored (commit `ba674d3`) and scored once; nothing was changed afterwards. All its sessions are scripted, not real candidates. The 0.918 on held-out v1 below is seen data for v3 and did not carry over.

| Set | How measured | Scorer | ROC AUC [95% CI] | Honest flagged at 40 | Cheating flagged at 40 |
|---|---|---|---|---|---|
| **Blind held-out**, 600 sessions, 20 behaviours (**never seen** by any model) | Written by Claude (AI agent) blind to the model and earlier sets; committed before scoring in `ba674d3`; scored once with `npm run eval:set -- heldout_blind` | **v3** | **0.552** [0.502 to 0.595] | 169/270 (62.6%) [56.7-68.1%] | 227/330 (68.8%) [63.6-73.5%] |
| | | v2 (frozen) | 0.552 [0.504 to 0.597] | 184/270 (68.1%) | 219/330 (66.4%) |
| | | v1 | 0.538 [0.496 to 0.58] | 270/270 (100%) | 327/330 (99.1%) |
| Held-out v1, 450 sessions (held out for v2, **seen** for v3) | Written by Claude after the v2 freeze, committed before v2 was scored (`dcce445`); v3 was then tuned on it | **v3** | **0.918** [0.893 to 0.941] | 4/180 (2.2%) [0.9-5.6%] | 195/270 (72.2%) [66.6-77.2%] |
| | | v2 (frozen) | 0.563 [0.512 to 0.616] | 59/180 (32.8%) | 131/270 (48.5%) |
| | | v1 | 0.495 [0.441 to 0.551] | 161/180 (89.4%) | 258/270 (95.6%) |
| Tuning, 270 sessions (**seen** for v2 and v3) | Written by the project; v2 and v3 were tuned on it | **v3** | **1** [1 to 1] | 0/90 (0%) [0-4.1%] | 171/180 (95%) [90.8-97.3%] |
| | | v2 (frozen) | 0.981 [0.955 to 1] | 3/90 (3.3%) | 180/180 (100%) |
| | | v1 | 0.877 [0.827 to 0.92] | 72/90 (80%) | 180/180 (100%) |

AUC CIs: stratified percentile bootstrap, 2000 resamples, paired across scorers; rate CIs: Wilson. Paired AUC differences on the blind set: v3 - v2 0 [-0.049 to 0.049], v3 - v1 0.013 [-0.044 to 0.07], v2 - v1 0.013 [-0.02 to 0.046]; on held-out v1: v3 - v2 0.355 [0.307 to 0.405], v3 - v1 0.424 [0.369 to 0.477], v2 - v1 0.069 [0.026 to 0.111]. Full tables per behaviour: [blind held-out](docs/results/heldout_blind_eval.md), [held-out v1](docs/results/heldout_eval.md), [tuning](docs/results/risk_eval.md).

What the blind set shows (v3, threshold 40, 30 sessions per behaviour; [set file](server/src/sim/sets/heldout_blind.ts)):

- On behaviours it has not seen, v3 barely separates honest from cheating sessions: the AUC CI reaches 0.502, and v3 is no better than v2 on this set.
- Cheating that slips through (score under 40): reading sticky notes with eye-only glances (30/30), an impersonator who behaves normally (30/30), a cheater who sits in a deliberately dim room and leaves the seat 2-5 times for up to 4 minutes (30/30, mean score 5.2), an off-camera helper (6/30), a single quick tab search (3/30), a second-monitor reader (2/30) and an auto-typer (2/30). The dim-room cheater carries the degraded-evidence flag in 30/30 sessions, exactly like the honest poor-lighting sessions (30/30).
- Honest sessions flagged: a non-touch-typist looking at the keyboard (30/30) and a candidate using allowed scratch paper (30/30), both scoring about as high as reading a phone on the lap (mean 73.8 and 73.5 against 73.3); a noisy home with people walking past (28/30); notifications, system dialogs and a page reload (21/30); copying and pasting their own code (21/30); a thinker who looks away (16/30); an unused docked second screen (13/30); assistive input such as dictation or an on-screen keyboard (10/30). Only the poor-lighting sessions are never flagged (0/30).
- Caught reliably: several tab searches with pastes (30/30), a chatbot or notes app beside the exam (30/30), a phone held in view (30/30) and a phone on the lap (30/30, but see the keyboard and scratch-paper rows above).

What changed from v2 to v3, and why. The v2 held-out evaluation (v2 frozen in `e3ab800`, held-out set v1 written by Claude, an AI coding agent, after the freeze and committed before scoring in `dcce445`) gave v2 an AUC of 0.563: it scored counts and total seconds per event type, so much cheating looked like honest noise (one look-up was one tab switch, like a notification; reading notes below the camera gave fewer "looking away" points than long thinking glances), and a dim room alone got 29/30 honest sessions flagged. v3 implements the change proposed then:

- the client now reports head-pose direction and frame brightness, and a page-hidden tab switch, a focus-only blur, and whether a pasted text was copied inside the exam are told apart;
- v3 weighs page-hidden switches above focus-only blurs and long pastes from outside above short pastes and copies, and counts glances per glance and by direction, so repeated downward glances weigh more than a few long upward or sideways ones;
- sustained low light becomes an environment check at the start of the exam and a "degraded evidence" flag: camera evidence recorded in low light is listed for the reviewer but not scored.

What the seen-data numbers do and do not show:

- On held-out v1, v3 still misses an off-camera helper (29/30 under 40), a single phone glance when the phone detector does not fire (15/30), a second-monitor reader (11/30), a split-screen assistant (8/30), a single tab look-up (7/30) and an impersonator swap (5/30); on the tuning set, a subtle cheater (8/30) and a copy-paster (1/30). It flags 1/30 sessions each of an unused second monitor, notifications, someone walking past and own-code edits.
- The dim-room honest sessions fall from a v2 mean of 53.9 to a v3 mean of 1.8 on held-out v1. All of them (30/30 in each set) carry the degraded-evidence flag, and no cheating session does, only because none of the seen cheating scripts take place in a dark room. A cheater who sits in the dark gets no camera score from v3, only the flag.
- These two sets were written as telemetry events, not raw behaviour. They are translated back into behaviour and replayed clip by clip, which reproduces their events exactly (a test checks all 720 sessions); the translation choices are listed in [legacy.ts](server/src/sim/behaviour/legacy.ts). Rendered instead on one live timeline, as a new set will be, held-out v1 gives v3 0.894 and v2 0.524 (tuning: 1 and 0.989; point estimates, diagnostic only).
- v3's parameters and threshold were adjusted by hand over a few rounds while looking at per-behaviour scores on both sets. Expect lower numbers on behaviours it has not seen.

How v3 was frozen: after tuning, commit `717f89a` recorded the threshold and the SHA-256 of the v3 scoring files, the client derivation code and the simulator in [server/src/sim/frozen.ts](server/src/sim/frozen.ts); a test and the eval script fail if any of them changes. The v2 freeze and its numbers are untouched.

**In-browser detection latency**, end-to-end test (`npm run test:e2e`, headless Chrome 158, WebGL backend, Apple M1 with 8 GB, fake 320x240 webcam): 144.6 ms per analysed frame at the median (face + landmarks 102.2 ms, phone 41.4 ms), 239.8 ms at p95, over 20 frames after 3 warm-up frames. The fake clip (one face, then four, then none) produced face counts 0, 1 and 4, and the reviewer page showed two "multiple faces" episodes (6 s in total).

**Detector benchmark on still frames** (`npm run bench:vision`, same machine and browser, 640x480 frames built from the face-api demo photos, 20 timed runs per case after 2 warm-up runs):

| Frame | Faces expected / detected | Total ms p50 (face + phone) | p95 |
|---|---|---|---|
| single face (3 different crops) | 1 / 1 (all 3) | 92.3 to 106.9 | 104.5 to 132.1 |
| three people | 3 / 3 | 125.3 (91.3 + 33.3) | 137.7 |
| four people | 4 / 4 | 125.5 (95.7 + 28.8) | 140.5 |
| empty frame | 0 / 0 | 86.3 | 100.7 |

Over all 120 timed frames: 102.3 ms p50, 135.6 ms p95, so at one analysed frame per second the detectors are busy for about 10% of each second on this machine. Face counts were correct in all 6 cases and all 120 runs. Cold model loading took 34.9 s in this run (models served by the local Next server while other jobs were using the machine); it happens once per page load. Raw output: [docs/results/vision_bench.json](docs/results/vision_bench.json). Six frames is a smoke test of the pipeline, not an accuracy study.

**Server**: telemetry batch round trip (HMAC verification, insert, full v3 risk recompute from all events) 3.3 ms median, 4.1 ms p95 over 1472 batches, in-process with an in-memory MongoDB, from `npm run eval:risk` on 2026-12-10 (machine-dependent, so not part of the drift check; v2 runs gave 3.8 to 7.3 ms median and up to 77.9 ms p95 on a busier machine).

**Tests**: 58 ai unit tests (vitest: risk scorers v2 and v3, explainer, episode tracker, head-pose direction, brightness, browser and keystroke derivation, plagiarism), 82 server tests (jest: SEB hashing, sandbox escapes, risk engine, full API flow incl. SEB gate, frozen v2 and v3 hashes, raw-behaviour simulator and replay of both legacy sets, held-out generator, AUC / bootstrap / drift-check helpers), 1 Playwright end-to-end flow. All pass locally; CI runs the same commands.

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
| CI | GitHub Actions | Typecheck, unit + API tests, full risk eval with drift check, build, Playwright e2e. |

## Project structure

```
siege/
├── ai/                       shared logic (no dependencies)
│   ├── risk-engine/          v3 signal table + scorer (server), frozen v2 scorer, explainer
│   ├── client-vision/        episode tracker, head pose + direction, frame brightness, face-api wrappers
│   ├── client-signals/       browser (tab / focus / clipboard / keys / window) and keystroke derivation
│   ├── plagiarism/           normalised-token similarity
│   └── tests/                vitest
├── server/                   Express API
│   ├── src/routes/           auth, exams, submissions (+ /run), telemetry, sessions (review), seb, ...
│   ├── src/services/seb/     Config Key, request hashes, .seb generation, guard
│   ├── src/services/sandbox/ process sandbox + grader
│   ├── src/sim/behaviour/    raw-behaviour simulator (SessionScript), rendering through the client code, set format
│   ├── src/sim/sets/         registered scenario sets (tuning, held-out v1, blind held-out)
│   ├── src/sim/              frozen models, legacy generators, risk evaluation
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
- Head pose is a landmark-geometry proxy, not gaze tracking. Its direction (down / up / side) and the brightness threshold for low light are checked on synthetic landmarks and pixels only, not calibrated on real faces or webcams.
- The sandbox is process-level. Run it in containers or microVMs for open, high-stakes use (see [docs/sandbox.md](docs/sandbox.md)).
- The SEB integration follows the published spec and is covered by tests, but has not yet been tried with a real SEB installation.
- The risk evaluation uses only scripted sessions, written by the project (tuning set) and by an AI agent (held-out set v1 and the blind held-out set), not real candidates. No set says how the score behaves on real exams; held-out set v1 showed that v2's tuning-set numbers were far too optimistic even on scripts, and the blind set did the same for v3 (AUC 0.918 on seen data, 0.552 blind).
- On the blind set v3 flags 62.6% of honest sessions at its threshold and misses eye-only note reading, impersonation and cheating in a dark room entirely. Use the score to order the review queue and point a reviewer at evidence, not as a verdict.
- Not scoring camera evidence in low light removes the dim-room false flags but also blinds the score to cheating in a dark room; such sessions rely on the degraded-evidence flag and a human reviewer.
- The simulator's raw behaviour is still a model: detector outputs (face counts, phone scores, brightness) are scripted, not produced by running the detectors on video.
- The bootstrap CIs cover resampling of the scripted sessions only, not the choice of which behaviours were scripted.
- It needs real, consented exam data (with ground truth) before any threshold can be trusted.

## Team

Built by a team of three for PS-003. Git history: Sasi Visvan wrote the AI module (`ai/`: face detection, liveness, phone detection, risk scorer, plagiarism detector and their tests), the in-browser proctoring pipeline (`useProctoring`: face-api SSD MobileNet + COCO-SSD integration, overlay, low-light fixes) and the exam workspace UI; the original server and client scaffolding came from teammates (Kathinking, mallavaramrahulreddy). The post-hackathon work described above (SEB lockdown, sandbox, risk engine v2, reviewer dashboard, tests, CI) is in the commits from December 2026.

## Documentation

| Document | Description |
|---|---|
| [Safe Exam Browser](docs/safe-exam-browser.md) | Policy modes, key verification, manual test steps |
| [Code sandbox](docs/sandbox.md) | Isolation controls and limits |
| [Risk evaluation, blind held-out](docs/results/heldout_blind_eval.md) | Blind set written by an AI agent after the v3 freeze, committed before scoring (`ba674d3`) |
| [Risk evaluation, held-out v1](docs/results/heldout_eval.md) | Held out for v2, seen data for v3 |
| [Risk evaluation, tuning](docs/results/risk_eval.md) | Tuning-set results (seen by every model, optimistic) |
| [Held-out set specification](docs/HELDOUT_SPEC.md) | For the writer of a blind held-out set: threat model, behaviour API, protocol |
| [Features research](docs/research/features.md) | Competitor analysis and feature inventory |
| [Architecture plan](docs/architecture/plan.md) | Original design per developer |
| [System design](docs/architecture/system-design.md) | Original end-to-end design |
| [API docs](docs/api/README.md) | Original API notes |
| [Contributing](CONTRIBUTING.md) | Team workflow |
| [Problem statement](docs/problem_statement.png) | PS-003 brief |
