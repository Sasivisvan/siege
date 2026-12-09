# Safe Exam Browser (SEB) integration

SIEGE uses [Safe Exam Browser](https://safeexambrowser.org) as the primary lockdown for exam delivery. SEB is an open-source kiosk browser for Windows, macOS and iOS: while an exam runs it blocks other applications, app switching, screen sharing and arbitrary URLs. SIEGE's in-browser AI proctoring (webcam face/phone/head-pose detection and behavioural telemetry) keeps running inside SEB as a second layer, and is the only layer for exams that do not use SEB.

## Per-exam policy

`settings.seb.mode` on each exam:

| Mode | Normal browser | Inside SEB with valid keys | Inside SEB with wrong keys |
|---|---|---|---|
| `off` | allowed | allowed (keys ignored) | allowed |
| `optional` | allowed, `SEB_ABSENT` risk factor (max +15) | allowed, `SEB_VERIFIED` recorded | allowed, `SEB_INVALID` risk factor (max +60) |
| `required` | **403 `SEB_REQUIRED`** + launch link | allowed | **403 `SEB_INVALID`** |

Recruiters set the mode, an optional quit password (stored only as its SHA-256, which is what SEB's `hashedQuitPassword` expects), extra allowed URLs and, optionally, Browser Exam Keys on the **Create exam** page.

## What the server generates

`GET /api/seb/exams/:examId/config.seb` returns an unencrypted plist XML `.seb` file (`Content-Type: application/seb`):

- `startURL` = `PUBLIC_BASE_URL/login?next=/exam?id=<examId>` (the candidate signs in inside SEB, then lands on the exam)
- `quitURL` = `PUBLIC_BASE_URL/exam/finished` (SEB quits when the submitted exam links there)
- `URLFilterEnable` + one allow rule for `PUBLIC_BASE_URL/*` (+ recruiter extras); everything else is blocked
- `sendBrowserExamKey` = true, so SEB adds its request-hash headers
- kiosk options: fullscreen view, no preferences window, no spell check / dictionary, private clipboard, no screen sharing, no virtual machines, app-switcher check, `permittedProcesses` empty (no third-party apps)
- camera allowed (`browserMediaCaptureCamera`, `allowVideoCapture`) so the AI proctoring layer still works; microphone off

The exam page links to it as `seb://host/...` (or `sebs://` for HTTPS), which opens SEB directly.

## How requests are verified

Implemented in `server/src/services/seb/keys.ts` and `config.ts`, following the SEB developer documentation:

1. **Config Key (CK).** The server serialises the exact settings dictionary it serves as *SEB-JSON* (keys sorted case-insensitively and recursively, `originatorVersion` removed, empty dictionaries removed, no whitespace, no escaping) and hashes it: `CK = hex(SHA-256(SEB-JSON))`. Because the dictionary is rebuilt deterministically from the exam, the server always knows which CK the candidate's SEB should have.
2. **`X-SafeExamBrowser-ConfigKeyHash`** must equal `hex(SHA-256(absoluteRequestUrl + CK))`, where the URL has its `#fragment` removed. The absolute URL is rebuilt from `PUBLIC_BASE_URL + req.originalUrl`, never from the client-supplied `Host` header.
3. **`X-SafeExamBrowser-RequestHash`** (Browser Exam Key) must equal `hex(SHA-256(absoluteRequestUrl + BEK))` for one of the BEKs the recruiter registered (one per SEB version/platform, copied from SEB's config tool).
4. **SEB JavaScript API.** Inside SEB 3.x, `window.SafeExamBrowser.security.configKey` (= `SHA-256(pageUrl + CK)`) and `.browserExamKey` are available. The SIEGE client refreshes them with `updateKeys()` and forwards them with the page URL (`X-Siege-Seb-Url`, `X-Siege-Seb-ConfigKey`, `X-Siege-Seb-BrowserExamKey`); the server accepts them only if the page URL is on `PUBLIC_BASE_URL`.

Comparisons are constant-time. Any one valid proof is enough. The check runs on every candidate exam request: start, autosave, code runs, telemetry and submit.

The Next.js app proxies `/api/*` to the Express server, so the URL SEB hashes (`http://<app-origin>/api/...`) is exactly what the server reconstructs.

## Tests

- `server/tests/seb.test.ts`: SEB-JSON ordering/escaping/empty-dict rules, Config Key, request hashes for CK and BEK, fragment stripping, URL binding, plist output. The SEB docs publish no input/output test vectors, so the expected digests were computed independently with Python's `hashlib` from hand-written SEB-JSON.
- `server/tests/api.flow.test.ts`: `.seb` download, `SEB_REQUIRED`, `SEB_INVALID`, replay of a valid hash on a different URL (refused), header CK, BEK and JS-API acceptance.
- Manual cross-check during development: the served `.seb` passes `plutil -lint`, and a separate Python implementation that parses the served plist with `plistlib` reproduced the server's Config Key exactly.

## Manual test with a real Safe Exam Browser

This has not been run against a real SEB install yet. To try it:

1. Install SEB 3.x from <https://safeexambrowser.org/download_en.html> (macOS or Windows).
2. Start SIEGE so that SEB can reach it, e.g. `PUBLIC_BASE_URL=http://localhost:3000 npm run demo` (for another machine, use a LAN address or an HTTPS tunnel and set `PUBLIC_BASE_URL` to it).
3. Sign in as `candidate@siege.dev` / `siege-demo-2026` in a normal browser and open **Proctored Final (Safe Exam Browser required)**. You should see the "Safe Exam Browser required" page.
4. Click **Launch in Safe Exam Browser** (or download the `.seb` file and double-click it). SEB starts in kiosk mode on the SIEGE login page.
5. Sign in again inside SEB. The exam should start and show the badge **SEB verified**; the reviewer page for that session shows *Safe Exam Browser: Verified* and the method (`header-config-key` or `js-api`).
6. Submit the exam and click **Quit Safe Exam Browser** (loads the quit URL).

If step 5 shows `SEB_INVALID`, compare the `X-Siege-Config-Key` response header of the `.seb` download with the Config Key SEB shows in its settings, and check that `PUBLIC_BASE_URL` matches the address in SEB's address bar exactly (scheme, host, port).

## Limits

- SEB cannot stop a second device (a phone) or a person in the room. The webcam layer covers part of that.
- The `.seb` file is served unencrypted and without login, as SEB downloads it before the candidate signs in. It contains no secrets beyond what every `.seb` carries (URLs, filter rules, the SHA-256 of the quit password).
- The Config Key covers only the keys present in the served file, as the SEB spec defines; SEB defaults for unlisted keys are not part of the hash.
