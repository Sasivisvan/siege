// ============================================
// SIEGE Server — Safe Exam Browser key handling
// ============================================
// Implements the hashing rules from the SEB developer docs:
//
// Config Key (https://safeexambrowser.org/developer/seb-config-key.html)
//   1. Take the settings dictionary of the .seb file.
//   2. Remove "originatorVersion".
//   3. Serialise to "SEB-JSON": no whitespace, no character
//      escaping, dictionary keys sorted case-insensitively
//      (recursively, also inside arrays), empty dictionaries
//      removed, <data> as Base64, <date> as ISO 8601.
//   4. ConfigKey = lowercase hex SHA-256 of that UTF-8 string.
//
// Request headers / JS API
//   X-SafeExamBrowser-ConfigKeyHash = hex SHA-256(absoluteUrlWithoutFragment + ConfigKey)
//   X-SafeExamBrowser-RequestHash   = hex SHA-256(absoluteUrlWithoutFragment + BrowserExamKey)
//   window.SafeExamBrowser.security.configKey / .browserExamKey use the same
//   formula with the URL of the current page.
// ============================================

import crypto from 'crypto';

export type PlistValue =
  | string
  | number
  | boolean
  | Date
  | Buffer
  | PlistValue[]
  | { [key: string]: PlistValue };

export type PlistDict = { [key: string]: PlistValue };

const isDict = (v: unknown): v is PlistDict =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date) && !Buffer.isBuffer(v);

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Case-insensitive, culture-invariant key order. Keys that differ only in
 * case are ordered lowercase-first ("allowWlan" before "allowWLAN"), as in the
 * SEB docs. SEB keys are ASCII letters/digits, so ordinal comparison of the
 * lowercased strings matches the invariant culture.
 */
export function compareSebKeys(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] === a[i].toLowerCase() ? -1 : 1;
  }
  return 0;
}

/** Format a <real> the way SEB expects (0.10000000000000001 -> 0.1). */
function formatNumber(n: number): string {
  if (!Number.isFinite(n)) throw new Error('SEB-JSON cannot encode non-finite numbers');
  return Number.isInteger(n) ? String(n) : String(parseFloat(n.toPrecision(15)));
}

function serialise(value: PlistValue): string | undefined {
  if (typeof value === 'string') return `"${value}"`; // no escaping, per spec
  if (typeof value === 'number') return formatNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return `"${value.toISOString()}"`;
  if (Buffer.isBuffer(value)) return `"${value.toString('base64')}"`;
  if (Array.isArray(value)) {
    const items = value.map(serialise).filter((v): v is string => v !== undefined);
    return `[${items.join(',')}]`;
  }
  if (isDict(value)) {
    const keys = Object.keys(value).sort(compareSebKeys);
    const parts: string[] = [];
    for (const k of keys) {
      const v = serialise(value[k]);
      if (v !== undefined) parts.push(`"${k}":${v}`);
    }
    if (parts.length === 0) return undefined; // empty dicts are removed
    return `{${parts.join(',')}}`;
  }
  return undefined;
}

/**
 * SEB-JSON serialisation of a settings dictionary (originatorVersion removed).
 */
export function toSebJson(settings: PlistDict): string {
  const copy: PlistDict = { ...settings };
  delete copy.originatorVersion;
  return serialise(copy) ?? '{}';
}

/** Config Key: hex SHA-256 of the SEB-JSON string. */
export function computeConfigKey(settings: PlistDict): string {
  return sha256Hex(toSebJson(settings));
}

/** Drop the fragment (#...) from an absolute URL. */
export function stripFragment(url: string): string {
  const i = url.indexOf('#');
  return i === -1 ? url : url.slice(0, i);
}

/**
 * The value SEB sends in X-SafeExamBrowser-ConfigKeyHash (key = Config Key) or
 * X-SafeExamBrowser-RequestHash (key = Browser Exam Key) for a request to `url`.
 */
export function computeRequestHash(url: string, key: string): string {
  return sha256Hex(stripFragment(url) + key);
}

/** Constant-time comparison of two hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a.toLowerCase(), 'hex'), Buffer.from(b.toLowerCase(), 'hex'));
}

/** True when `received` equals SHA-256(url + key) for any of `keys`. */
export function verifyRequestHash(url: string, received: string | undefined, keys: string[]): boolean {
  if (!received) return false;
  return keys.some((k) => k && safeEqualHex(computeRequestHash(url, k), received.trim()));
}

// --- plist XML (the .seb file body) ---

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistNode(value: PlistValue, indent: string): string {
  const next = indent + '  ';
  if (typeof value === 'string') return `${indent}<string>${xmlEscape(value)}</string>`;
  if (typeof value === 'number')
    return Number.isInteger(value) ? `${indent}<integer>${value}</integer>` : `${indent}<real>${value}</real>`;
  if (typeof value === 'boolean') return `${indent}<${value}/>`;
  if (value instanceof Date) return `${indent}<date>${value.toISOString().replace(/\.\d{3}Z$/, 'Z')}</date>`;
  if (Buffer.isBuffer(value)) return `${indent}<data>${value.toString('base64')}</data>`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    return `${indent}<array>\n${value.map((v) => plistNode(v, next)).join('\n')}\n${indent}</array>`;
  }
  const keys = Object.keys(value).sort(compareSebKeys);
  if (keys.length === 0) return `${indent}<dict/>`;
  const body = keys
    .map((k) => `${next}<key>${xmlEscape(k)}</key>\n${plistNode(value[k], next)}`)
    .join('\n');
  return `${indent}<dict>\n${body}\n${indent}</dict>`;
}

/** Serialise settings as an Apple plist XML document (unencrypted .seb). */
export function toPlistXml(settings: PlistDict): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistNode(settings, ''),
    '</plist>',
    '',
  ].join('\n');
}
