import type { RunbookChunk, BM25Index } from "@/lib/runbooks/schema";

/**
 * Tokenize text for BM25 indexing/querying.
 * - Splits on whitespace and punctuation boundaries
 * - Preserves PascalCase / camelCase / ALLCAPS tokens (e.g. AccessDeniedException, CrashLoopBackOff)
 * - Preserves numeric codes (e.g. 503, 429)
 * - Lowercases purely-lowercase tokens
 */
export function tokenize(text: string): string[] {
  // Split on whitespace and common punctuation, keeping alphanumeric+underscore runs
  const rawTokens = text.split(/[\s,;:()\[\]{}<>|\\/"'`!?@#%^&*+=~]+/);

  const tokens: string[] = [];
  for (const raw of rawTokens) {
    if (!raw) continue;
    // Strip leading/trailing dots and hyphens
    const cleaned = raw.replace(/^[.\-]+|[.\-]+$/g, "");
    if (!cleaned) continue;

    // If purely lowercase or purely numeric → lowercase
    // If mixed case (PascalCase, camelCase, ALLCAPS) → preserve
    if (/^[a-z0-9_]+$/.test(cleaned)) {
      tokens.push(cleaned.toLowerCase());
    } else if (/^[A-Z0-9_]+$/.test(cleaned)) {
      // ALL CAPS: keep as-is (e.g. FAILED, IRSA) and also add lowercased variant
      tokens.push(cleaned);
      tokens.push(cleaned.toLowerCase());
    } else {
      // Mixed case (PascalCase, camelCase): keep as-is
      tokens.push(cleaned);
      // Also add a lowercased version for fuzzy matching
      tokens.push(cleaned.toLowerCase());
    }
  }

  return tokens.filter((t) => t.length > 0);
}

export function buildBM25Index(chunks: RunbookChunk[]): BM25Index {
  const termFrequencies: Record<string, number[]> = {};
  const documentFrequencies: Record<string, number> = {};
  let totalLength = 0;

  const docTokens: string[][] = chunks.map((chunk) => {
    const tokens = tokenize(chunk.text + " " + chunk.title + " " + chunk.errorCodes.join(" "));
    totalLength += tokens.length;
    return tokens;
  });

  // Build term frequencies per document
  for (let i = 0; i < docTokens.length; i++) {
    const tokenCounts: Record<string, number> = {};
    for (const token of docTokens[i]) {
      tokenCounts[token] = (tokenCounts[token] ?? 0) + 1;
    }

    for (const [term, count] of Object.entries(tokenCounts)) {
      if (!termFrequencies[term]) {
        termFrequencies[term] = new Array(chunks.length).fill(0);
      }
      termFrequencies[term][i] = count;
    }
  }

  // Build document frequencies (number of docs containing the term)
  for (const [term, freqs] of Object.entries(termFrequencies)) {
    documentFrequencies[term] = freqs.filter((f) => f > 0).length;
  }

  const avgDocLength = chunks.length > 0 ? totalLength / chunks.length : 0;

  return {
    chunks,
    termFrequencies,
    documentFrequencies,
    avgDocLength,
  };
}

export function bm25Score(
  query: string,
  chunkIdx: number,
  index: BM25Index,
  k1 = 1.5,
  b = 0.75
): number {
  const queryTokens = tokenize(query);
  const N = index.chunks.length;
  const chunk = index.chunks[chunkIdx];

  // Document length = sum of tf for all terms in this doc
  let docLength = 0;
  for (const freqs of Object.values(index.termFrequencies)) {
    docLength += freqs[chunkIdx] ?? 0;
  }

  let score = 0;

  for (const token of queryTokens) {
    const tf = index.termFrequencies[token]?.[chunkIdx] ?? 0;
    const df = index.documentFrequencies[token] ?? 0;

    if (tf === 0 || df === 0) continue;

    const idf = Math.log((N - df + 0.5) / (df + 0.5) + 1);
    const tfNorm =
      (tf * (k1 + 1)) /
      (tf + k1 * (1 - b + b * (docLength / index.avgDocLength)));

    score += idf * tfNorm;
  }

  // Boost if query tokens appear in errorCodes or title
  const lowerTitle = chunk.title.toLowerCase();
  const lowerErrorCodes = chunk.errorCodes.map((e) => e.toLowerCase());
  const uniqueQueryTokens = [...new Set(queryTokens)];

  let boost = false;
  for (const token of uniqueQueryTokens) {
    const lToken = token.toLowerCase();
    if (
      lowerTitle.includes(lToken) ||
      lowerErrorCodes.some((ec) => ec.includes(lToken))
    ) {
      boost = true;
      break;
    }
  }

  if (boost && score > 0) {
    score *= 1.5;
  }

  return score;
}

export function bm25RankAll(
  query: string,
  index: BM25Index,
  serviceFilter?: string
): Array<{ chunkIdx: number; score: number }> {
  const results: Array<{ chunkIdx: number; score: number }> = [];

  for (let i = 0; i < index.chunks.length; i++) {
    const chunk = index.chunks[i];

    // Apply service filter
    if (serviceFilter && serviceFilter !== "all" && chunk.service !== serviceFilter) {
      continue;
    }

    const score = bm25Score(query, i, index);
    results.push({ chunkIdx: i, score });
  }

  return results.sort((a, b) => b.score - a.score);
}
