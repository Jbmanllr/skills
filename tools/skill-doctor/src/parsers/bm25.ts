import { CATALOG_THRESHOLDS } from "../thresholds.ts";

const STOPWORDS = new Set<string>([
  "a",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "help",
  "helps",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "not",
  "of",
  "on",
  "or",
  "that",
  "the",
  "their",
  "this",
  "to",
  "use",
  "user",
  "users",
  "using",
  "when",
  "whenever",
  "with",
  "without",
  "you",
  "your",
  "skill",
  "skills",
  "tool",
  "tools",
  "agent",
  "agents",
]);

export function tokenizeContent(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g);
  if (!matches) return [];
  const out: string[] = [];
  for (const raw of matches) {
    for (const part of raw.split(/[-_]+/)) {
      if (part.length > 1 && !STOPWORDS.has(part)) {
        out.push(part);
      }
    }
  }
  return out;
}

export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): {
  readonly score: number;
  readonly shared: readonly string[];
} {
  if (a.size === 0 || b.size === 0) return { score: 0, shared: [] };
  const shared: string[] = [];
  for (const tok of a) {
    if (b.has(tok)) shared.push(tok);
  }
  const union = a.size + b.size - shared.length;
  shared.sort();
  return {
    score: union === 0 ? 0 : shared.length / union,
    shared,
  };
}

export interface Bm25Collision {
  readonly skill: string;
  readonly competitor: string;
  readonly selfScore: number;
  readonly competitorScore: number;
  readonly relativeMargin: number;
  readonly inverted: boolean;
}

export interface Bm25DocInput {
  readonly skill: string;
  readonly name: string;
  readonly description: string;
}

export function computeBm25Confusion(inputs: readonly Bm25DocInput[]): readonly Bm25Collision[] {
  const N = inputs.length;
  if (N < 2) return [];

  const docs: string[][] = inputs.map((item) => {
    const nameTokens = tokenizeContent(item.name);
    const descTokens = tokenizeContent(item.description);
    return [...nameTokens, ...nameTokens, ...descTokens];
  });

  const avgdl = docs.reduce((acc, d) => acc + d.length, 0) / N || 1;
  const df = new Map<string, number>();
  const tfs: Map<string, number>[] = docs.map((doc) => {
    const counts = new Map<string, number>();
    for (const tok of doc) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
    for (const uniqueTok of counts.keys()) {
      df.set(uniqueTok, (df.get(uniqueTok) ?? 0) + 1);
    }
    return counts;
  });

  const k1 = CATALOG_THRESHOLDS.bm25K1;
  const b = CATALOG_THRESHOLDS.bm25B;

  function scoreQuery(queryTokens: readonly string[], docIdx: number): number {
    const tf = tfs[docIdx];
    const dl = docs[docIdx]?.length ?? 0;
    if (!tf || dl === 0) return 0;
    let total = 0;
    for (const q of queryTokens) {
      const f = tf.get(q);
      if (f === undefined) continue;
      const docFreq = df.get(q) ?? 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      total += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * dl) / avgdl));
    }
    return total;
  }

  const collisions: Bm25Collision[] = [];
  for (let i = 0; i < N; i += 1) {
    const item = inputs[i];
    if (!item) continue;
    const queryTokens = tokenizeContent(item.description);
    if (queryTokens.length < CATALOG_THRESHOLDS.minTokensForCollision) continue;

    const selfScore = scoreQuery(queryTokens, i);
    if (selfScore <= 0) continue;

    let bestOtherScore = -1;
    let bestOtherIdx = -1;
    for (let j = 0; j < N; j += 1) {
      if (j === i || inputs[j]?.skill.toLowerCase() === item.skill.toLowerCase()) continue;
      const sc = scoreQuery(queryTokens, j);
      if (sc > bestOtherScore) {
        bestOtherScore = sc;
        bestOtherIdx = j;
      }
    }

    if (bestOtherIdx === -1 || bestOtherScore <= 0) continue;
    const relativeMargin = (selfScore - bestOtherScore) / Math.max(selfScore, 1e-9);
    const inverted = bestOtherScore >= selfScore;
    if (inverted || relativeMargin < CATALOG_THRESHOLDS.bm25MinRelativeMargin) {
      const competitor = inputs[bestOtherIdx]?.skill ?? "unknown";
      collisions.push({
        skill: item.skill,
        competitor,
        selfScore: Math.round(selfScore * 1000) / 1000,
        competitorScore: Math.round(bestOtherScore * 1000) / 1000,
        relativeMargin: Math.round(relativeMargin * 1000) / 1000,
        inverted,
      });
    }
  }

  return collisions;
}

const NEGATIVE_TRIGGER_SKILL_RE =
  /\buse\s+(?:the\s+)?`?([a-z0-9]+(?:-[a-z0-9]+)+)`?(?:\s+skill)?\s+instead\b/gi;

export function extractNegativeTriggerSkillRefs(description: string): readonly string[] {
  const refs: string[] = [];
  NEGATIVE_TRIGGER_SKILL_RE.lastIndex = 0;
  let match = NEGATIVE_TRIGGER_SKILL_RE.exec(description);
  while (match !== null) {
    if (match[1]) {
      refs.push(match[1].toLowerCase());
    }
    match = NEGATIVE_TRIGGER_SKILL_RE.exec(description);
  }
  return refs;
}
