// ============================================
// SIEGE Server — Safe Exam Browser exam config + guard
// ============================================
// * buildSebSettings(exam): the settings dictionary for the
//   exam's .seb file (start URL, quit URL, URL allow-list,
//   kiosk/lockdown options, camera allowed for proctoring).
// * checkSeb(req, exam): validates the SEB headers / JS-API
//   keys on a request against the keys this exam expects.
// * enforceSeb(...): refuses the request when the exam
//   requires SEB and the keys are missing or wrong.
// ============================================

import type { Request } from 'express';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import {
  computeConfigKey,
  toPlistXml,
  verifyRequestHash,
  safeEqualHex,
  computeRequestHash,
  type PlistDict,
} from './keys.js';

export type SebMode = 'off' | 'optional' | 'required';

export interface SebExamLike {
  _id: unknown;
  title?: string;
  settings?: {
    seb?: {
      mode?: SebMode;
      quitPasswordHash?: string;
      allowedUrls?: string[];
      browserExamKeys?: string[];
    };
  };
}

export interface SebCheck {
  mode: SebMode;
  /** The request looks like it came from SEB (any SEB header or user agent). */
  detected: boolean;
  /** Keys matched this exam's Config Key or a registered Browser Exam Key. */
  verified: boolean;
  method: 'header-config-key' | 'header-browser-exam-key' | 'js-api' | null;
  version?: string;
  /** SEB keys were present but did not match. */
  invalid: boolean;
}

export const sebModeOf = (exam: SebExamLike): SebMode => exam.settings?.seb?.mode ?? 'off';

export function sebUrls(examId: string) {
  const base = env.PUBLIC_BASE_URL;
  const examPath = `/exam?id=${examId}`;
  return {
    base,
    startUrl: `${base}/login?next=${encodeURIComponent(examPath)}`,
    quitUrl: `${base}/exam/finished`,
    configUrl: `${base}/api/seb/exams/${examId}/config.seb`,
    // seb:// for http, sebs:// for https: SEB downloads the .seb file over the
    // matching scheme and starts the exam.
    launchUrl: `${base}/api/seb/exams/${examId}/config.seb`.replace(/^http(s?):\/\//, (_m, s) => (s ? 'sebs://' : 'seb://')),
  };
}

/**
 * Settings dictionary for the exam's .seb file. Deterministic for a given
 * exam + PUBLIC_BASE_URL, so the Config Key can be recomputed on every request.
 */
export function buildSebSettings(exam: SebExamLike): PlistDict {
  const examId = String(exam._id);
  const seb = exam.settings?.seb ?? {};
  const { base, startUrl, quitUrl } = sebUrls(examId);

  const allowRules: PlistDict[] = [`${base}/*`, ...(seb.allowedUrls ?? [])].map((expression) => ({
    action: 1, // 1 = allow, 0 = block
    active: true,
    expression,
    regex: false,
  }));

  const settings: PlistDict = {
    originatorVersion: 'SIEGE_1.0', // excluded from the Config Key
    sebConfigPurpose: 0, // 0 = start an exam
    startURL: startUrl,
    quitURL: quitUrl,
    quitURLConfirm: false,
    allowQuit: true,
    sendBrowserExamKey: true, // send X-SafeExamBrowser-* request headers
    examSessionClearCookiesOnStart: true,
    browserViewMode: 1, // fullscreen kiosk
    allowPreferencesWindow: false,
    allowSpellCheck: false,
    allowDictionaryLookup: false,
    enablePrivateClipboard: true,
    allowScreenSharing: false,
    allowVirtualMachine: false,
    enableAppSwitcherCheck: true,
    forceAppFolderInstall: true,
    showTaskBar: true,
    showReloadButton: true,
    browserWindowAllowReload: true,
    permittedProcesses: [], // no third-party applications
    // Camera stays available so the in-browser AI proctoring layer still works
    browserMediaCaptureCamera: true, // macOS / iOS key
    allowVideoCapture: true, // Windows key
    browserMediaCaptureMicrophone: false,
    allowAudioCapture: false,
    URLFilterEnable: true,
    URLFilterEnableContentFilter: false,
    URLFilterRules: allowRules,
  };
  if (seb.quitPasswordHash) settings.hashedQuitPassword = seb.quitPasswordHash;
  return settings;
}

export function examConfigKey(exam: SebExamLike): string {
  return computeConfigKey(buildSebSettings(exam));
}

export function examSebFile(exam: SebExamLike): string {
  return toPlistXml(buildSebSettings(exam));
}

/** The absolute URL the candidate's browser requested (as SEB hashes it). */
export function absoluteRequestUrl(req: Request): string {
  return env.PUBLIC_BASE_URL + req.originalUrl;
}

const header = (req: Request, name: string) => {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Validate the SEB evidence on a request.
 *
 * Accepted evidence (any one is enough):
 *  1. X-SafeExamBrowser-ConfigKeyHash = SHA256(requestUrl + ConfigKey)
 *  2. X-SafeExamBrowser-RequestHash   = SHA256(requestUrl + BEK), for a BEK
 *     registered on the exam
 *  3. JS API values forwarded by the SIEGE client:
 *     X-Siege-Seb-Url (page URL) + X-Siege-Seb-ConfigKey
 *     (= SafeExamBrowser.security.configKey = SHA256(pageUrl + ConfigKey)),
 *     or X-Siege-Seb-BrowserExamKey for a registered BEK. The page URL must
 *     be on PUBLIC_BASE_URL.
 */
export function checkSeb(req: Request, exam: SebExamLike): SebCheck {
  const mode = sebModeOf(exam);
  const ua = String(req.headers['user-agent'] ?? '');
  const versionMatch = ua.match(/SEB\/([\d.]+)/);
  const ckHeader = header(req, 'x-safeexambrowser-configkeyhash');
  const bekHeader = header(req, 'x-safeexambrowser-requesthash');
  const jsUrl = header(req, 'x-siege-seb-url');
  const jsCk = header(req, 'x-siege-seb-configkey');
  const jsBek = header(req, 'x-siege-seb-browserexamkey');

  const detected = !!(ckHeader || bekHeader || jsCk || jsBek || versionMatch);
  const result: SebCheck = {
    mode,
    detected,
    verified: false,
    method: null,
    version: versionMatch?.[1],
    invalid: false,
  };
  if (!detected) return result;

  const configKey = examConfigKey(exam);
  const beks = exam.settings?.seb?.browserExamKeys ?? [];
  const url = absoluteRequestUrl(req);

  if (ckHeader && verifyRequestHash(url, ckHeader, [configKey])) {
    result.verified = true;
    result.method = 'header-config-key';
  } else if (bekHeader && verifyRequestHash(url, bekHeader, beks)) {
    result.verified = true;
    result.method = 'header-browser-exam-key';
  } else if (jsUrl && jsUrl.startsWith(env.PUBLIC_BASE_URL + '/')) {
    if (jsCk && safeEqualHex(computeRequestHash(jsUrl, configKey), jsCk)) {
      result.verified = true;
      result.method = 'js-api';
    } else if (jsBek && verifyRequestHash(jsUrl, jsBek, beks)) {
      result.verified = true;
      result.method = 'js-api';
    }
  }

  result.invalid = !result.verified && !!(ckHeader || bekHeader || jsCk || jsBek);
  return result;
}

/**
 * Throw 403 SEB_REQUIRED / SEB_INVALID when the exam requires SEB and the
 * request does not carry valid keys. Returns the check otherwise.
 */
export function enforceSeb(req: Request, exam: SebExamLike): SebCheck {
  const check = checkSeb(req, exam);
  if (check.mode === 'required' && !check.verified) {
    const urls = sebUrls(String(exam._id));
    throw new AppError(
      check.invalid
        ? 'Safe Exam Browser keys do not match this exam. Download the exam configuration again.'
        : 'This exam must be taken in Safe Exam Browser.',
      403,
      check.invalid ? 'SEB_INVALID' : 'SEB_REQUIRED',
      { launchUrl: urls.launchUrl, configUrl: urls.configUrl }
    );
  }
  return check;
}
