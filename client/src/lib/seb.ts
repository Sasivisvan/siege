// ============================================
// SIEGE Client — Safe Exam Browser JavaScript API
// ============================================
// Inside Safe Exam Browser (3.x), window.SafeExamBrowser exposes
//   security.configKey      = SHA256(pageUrl + ConfigKey)
//   security.browserExamKey = SHA256(pageUrl + BrowserExamKey)
//   security.updateKeys(cb) refreshes both for the current URL
// SIEGE forwards these with the page URL so the server can verify them
// (in addition to the X-SafeExamBrowser-* headers SEB adds itself).
// ============================================

interface SebSecurity {
  configKey?: string;
  browserExamKey?: string;
  updateKeys?: (callback: () => void) => void;
}

interface SebApi {
  version?: string;
  security?: SebSecurity;
}

export function getSebApi(): SebApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { SafeExamBrowser?: SebApi }).SafeExamBrowser;
}

/** True when running inside Safe Exam Browser (JS API or user agent). */
export function isInSeb(): boolean {
  if (typeof window === 'undefined') return false;
  return !!getSebApi() || /\bSEB\//.test(navigator.userAgent);
}

function refreshKeys(security: SebSecurity): Promise<void> {
  return new Promise((resolve) => {
    if (typeof security.updateKeys !== 'function') return resolve();
    const timer = setTimeout(resolve, 500);
    try {
      security.updateKeys(() => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/** Headers carrying the SEB JS-API keys for the current page, if any. */
export async function sebHeaders(): Promise<Record<string, string>> {
  const seb = getSebApi();
  if (!seb?.security) return {};
  await refreshKeys(seb.security);
  const headers: Record<string, string> = {
    'x-siege-seb-url': window.location.href.split('#')[0],
  };
  if (seb.security.configKey) headers['x-siege-seb-configkey'] = seb.security.configKey;
  if (seb.security.browserExamKey) headers['x-siege-seb-browserexamkey'] = seb.security.browserExamKey;
  return headers;
}
