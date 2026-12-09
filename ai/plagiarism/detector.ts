// ============================================
// SIEGE — Plagiarism Detector
// ============================================
// Code similarity on normalized token sequences: identifiers,
// numbers and strings are abstracted, then token 3-gram Jaccard
// and token edit distance are combined.
// ============================================

/**
 * Calculates the Levenshtein distance between two strings.
 */
function levenshteinDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  const matrix = Array.from({ length: a.length + 1 }, () => 
    new Array(b.length + 1).fill(0)
  );

  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,      // Deletion
        matrix[i][j - 1] + 1,      // Insertion
        matrix[i - 1][j - 1] + cost // Substitution
      );
    }
  }

  return matrix[a.length][b.length];
}

const KEYWORDS = new Set([
  // JS / TS
  'function', 'return', 'if', 'else', 'for', 'while', 'do', 'let', 'const', 'var', 'class',
  'new', 'this', 'import', 'export', 'from', 'async', 'await', 'try', 'catch', 'throw',
  'switch', 'case', 'break', 'continue', 'of', 'in', 'typeof', 'null', 'undefined', 'true', 'false',
  // Python
  'def', 'elif', 'lambda', 'None', 'True', 'False', 'and', 'or', 'not', 'is', 'pass', 'with',
  'as', 'yield', 'print', 'range', 'len',
  // C / C++ / Java
  'int', 'long', 'float', 'double', 'char', 'bool', 'void', 'public', 'private', 'static',
  'struct', 'include', 'using', 'namespace', 'std', 'vector', 'string',
]);

/**
 * Tokenize source code into a normalized token sequence.
 * Comments and whitespace are dropped; user identifiers become `ID`,
 * numbers `NUM` and string literals `STR`, so renaming variables
 * does not change the sequence (the classic JPlag/MOSS trick).
 */
export function tokenize(code: string): string[] {
  const clean = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*|#.*/g, ' ');
  const raw = clean.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|[^\s\w]/g) ?? [];
  return raw.map((t) => {
    if (/^["'`]/.test(t)) return 'STR';
    if (/^\d/.test(t)) return 'NUM';
    if (/^[A-Za-z_$]/.test(t)) return KEYWORDS.has(t) ? t : 'ID';
    return t;
  });
}

/** Multiset of token k-grams. */
function kgrams(tokens: string[], k = 3): Map<string, number> {
  const grams = new Map<string, number>();
  for (let i = 0; i + k <= tokens.length; i++) {
    const g = tokens.slice(i, i + k).join(' ');
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  return grams;
}

/**
 * Weighted Jaccard similarity between two k-gram multisets.
 */
function jaccardSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 && b.size === 0) return 1.0;
  let inter = 0;
  let union = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key) ?? 0;
    const y = b.get(key) ?? 0;
    inter += Math.min(x, y);
    union += Math.max(x, y);
  }
  return union === 0 ? 0 : inter / union;
}

export interface PlagiarismResult {
  similarityScore: number; // 0 to 100
  isPlagiarized: boolean;  // true if score > threshold
  metrics: {
    levenshteinSimilarity: number;
    jaccardSimilarity: number;
  };
}

/**
 * Calculate similarity between two source code strings.
 * 
 * @param sourceA - First code snippet
 * @param sourceB - Second code snippet
 * @param threshold - Plagiarism threshold (0-100), default 80%
 * @returns PlagiarismResult with final score
 */
export function calculateSimilarity(
  sourceA: string,
  sourceB: string,
  threshold: number = 80
): PlagiarismResult {
  // 1. Normalized token k-gram Jaccard (robust to renaming and reformatting)
  const tokensA = tokenize(sourceA);
  const tokensB = tokenize(sourceB);
  const jaccard = jaccardSimilarity(kgrams(tokensA), kgrams(tokensB)) * 100;

  // 2. Edit similarity over the normalized token sequences (order-aware).
  //    Bounded to keep the O(n*m) matrix small.
  let levenshteinSim: number;
  if (tokensA.length < 2000 && tokensB.length < 2000) {
    const distance = levenshteinDistance(tokensA, tokensB);
    const maxLength = Math.max(tokensA.length, tokensB.length);
    levenshteinSim = maxLength === 0 ? 100 : ((maxLength - distance) / maxLength) * 100;
  } else {
    levenshteinSim = jaccard;
  }

  // Combine: structure (k-grams) weighted above order (edit distance)
  const finalScore = (jaccard * 0.6) + (levenshteinSim * 0.4);

  return {
    similarityScore: Math.round(finalScore * 100) / 100,
    isPlagiarized: finalScore >= threshold,
    metrics: {
      levenshteinSimilarity: Math.round(levenshteinSim * 100) / 100,
      jaccardSimilarity: Math.round(jaccard * 100) / 100
    }
  };
}
