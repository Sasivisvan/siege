// Safe Exam Browser key hashing. Expected digests were computed independently
// with Python's hashlib from hand-written SEB-JSON (the SEB docs publish no
// input/output test vectors).
import {
  toSebJson, computeConfigKey, computeRequestHash, verifyRequestHash, compareSebKeys,
  stripFragment, toPlistXml, sha256Hex,
} from '../src/services/seb/keys';

const SETTINGS = {
  originatorVersion: 'SEB_OSX_3.4', // must be ignored
  startURL: 'http://localhost:3000/login?next=%2Fexam',
  URLFilterRules: [{ regex: false, expression: 'http://localhost:3000/*', active: true, action: 1 }],
  allowQuit: true,
  sebConfigPurpose: 0,
  URLFilterEnable: true,
  browserMessagingSocket: 'ws:\\localhost:8706', // backslash must not be escaped
  emptyDict: {}, // empty dicts are removed
};

const EXPECTED_JSON =
  '{"allowQuit":true,"browserMessagingSocket":"ws:\\localhost:8706","sebConfigPurpose":0,' +
  '"startURL":"http://localhost:3000/login?next=%2Fexam","URLFilterEnable":true,' +
  '"URLFilterRules":[{"action":1,"active":true,"expression":"http://localhost:3000/*","regex":false}]}';
const EXPECTED_CK = '33e8b800ebb94fdd6af72f862b3f6dc0ebbb3f7c8759d9bc7382afdf019cd974';
const URL = 'http://localhost:3000/api/exams/abc/start';
const EXPECTED_CK_HASH = 'c94481ba925c0162ebcf3f36519670dc710ae1f52aea5a01d9d07db280df92ac';
const BEK = 'a'.repeat(64);
const EXPECTED_BEK_HASH = '10fea5b50cd42e15143267eb0e41114e7b4230dcb156e28ca011a31ad8045c9b';

describe('SEB-JSON serialisation (Config Key spec)', () => {
  it('sorts keys case-insensitively, recursively, drops originatorVersion and empty dicts, no escaping', () => {
    expect(toSebJson(SETTINGS)).toBe(EXPECTED_JSON);
  });

  it('orders keys that differ only in case lowercase-first (allowWlan before allowWLAN)', () => {
    expect(['allowWLAN', 'allowWlan', 'URLFilterEnable', 'allowQuit'].sort(compareSebKeys)).toEqual([
      'allowQuit', 'allowWlan', 'allowWLAN', 'URLFilterEnable',
    ]);
  });

  it('formats reals without float noise', () => {
    expect(toSebJson({ zoom: 0.1 + 0.2, n: 3 })).toBe('{"n":3,"zoom":0.3}');
  });

  it('Config Key is the SHA-256 hex of the SEB-JSON string', () => {
    expect(computeConfigKey(SETTINGS)).toBe(EXPECTED_CK);
    expect(computeConfigKey(SETTINGS)).toBe(sha256Hex(EXPECTED_JSON));
  });

  it('Config Key ignores originatorVersion but changes with any real setting', () => {
    expect(computeConfigKey({ ...SETTINGS, originatorVersion: 'other' })).toBe(EXPECTED_CK);
    expect(computeConfigKey({ ...SETTINGS, allowQuit: false })).not.toBe(EXPECTED_CK);
  });
});

describe('request hashes', () => {
  it('X-SafeExamBrowser-ConfigKeyHash = SHA256(url + ConfigKey)', () => {
    expect(computeRequestHash(URL, EXPECTED_CK)).toBe(EXPECTED_CK_HASH);
  });

  it('X-SafeExamBrowser-RequestHash = SHA256(url + BrowserExamKey)', () => {
    expect(computeRequestHash(URL, BEK)).toBe(EXPECTED_BEK_HASH);
  });

  it('ignores the URL fragment', () => {
    expect(stripFragment(URL + '#q3')).toBe(URL);
    expect(computeRequestHash(URL + '#q3', EXPECTED_CK)).toBe(EXPECTED_CK_HASH);
  });

  it('verifies against any of several keys, case-insensitively, and rejects others', () => {
    expect(verifyRequestHash(URL, EXPECTED_BEK_HASH.toUpperCase(), ['b'.repeat(64), BEK])).toBe(true);
    expect(verifyRequestHash(URL, EXPECTED_BEK_HASH, ['b'.repeat(64)])).toBe(false);
    expect(verifyRequestHash(URL + '?x=1', EXPECTED_BEK_HASH, [BEK])).toBe(false); // bound to the URL
    expect(verifyRequestHash(URL, 'not-hex', [BEK])).toBe(false);
    expect(verifyRequestHash(URL, undefined, [BEK])).toBe(false);
  });
});

describe('plist XML (.seb body)', () => {
  it('emits a plist dict with typed values and escaped strings', () => {
    const xml = toPlistXml({ startURL: 'http://x/?a=1&b=2', allowQuit: true, n: 1, list: [] });
    expect(xml).toContain('<!DOCTYPE plist');
    expect(xml).toContain('<key>startURL</key>');
    expect(xml).toContain('<string>http://x/?a=1&amp;b=2</string>');
    expect(xml).toContain('<true/>');
    expect(xml).toContain('<integer>1</integer>');
    expect(xml).toContain('<array/>');
  });
});
