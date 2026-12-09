import fs from "fs";
import path from "path";
import type { RunbookChunk, BM25Index } from "@/lib/runbooks/schema";
import { buildBM25Index, bm25RankAll, tokenize } from "./bm25";

export type RetrievalMode = "hybrid" | "vector" | "bm25";
export type ConfidenceLevel = "high" | "medium" | "low";

export interface ScoredChunk {
  chunk: RunbookChunk;
  chunkIdx: number;
  bm25Score: number;
  vectorScore: number;
  rrfScore: number;
  bm25Rank: number;
  vectorRank: number;
  finalRank: number;
}

export interface RetrievalResult {
  chunks: ScoredChunk[];
  confidence: ConfidenceLevel;
  mode: RetrievalMode;
  retrievalMs: number;
}

const MIN_VECTOR_SCORE = 0.15;
const MIN_BM25_RELEVANCE = 1.0;
const MIN_VECTOR_RELEVANCE = 0.25;
const RRF_K = 60;

const STOPWORDS = new Set<string>([
  "a", "an", "the", "is", "in", "on", "at", "to", "for", "of", "and", "or",
  "but", "not", "with", "this", "that", "are", "was", "were", "be", "been",
  "has", "have", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "can", "it", "its", "i", "me", "my", "we",
  "our", "you", "your", "he", "she", "they", "them", "their",
]);

/** Load the BM25 index JSON from disk, with a primary and fallback path. */
function loadIndex(): BM25Index {
  // turbopackIgnore: intentional runtime file read scoped to data/index
  const primaryPath = path.join(process.cwd(), /*turbopackIgnore: true*/ "data/index/chunks_index.json");
  const fallbackPath = path.join(process.cwd(), /*turbopackIgnore: true*/ "../data/index/chunks_index.json");

  let raw: string | null = null;

  if (fs.existsSync(primaryPath)) {
    raw = fs.readFileSync(primaryPath, "utf-8");
  } else if (fs.existsSync(fallbackPath)) {
    raw = fs.readFileSync(fallbackPath, "utf-8");
  }

  if (raw) {
    return JSON.parse(raw) as BM25Index;
  }

  return {
    chunks: [],
    termFrequencies: {},
    documentFrequencies: {},
    avgDocLength: 0,
  };
}

/**
 * Compute a lightweight TF-IDF cosine similarity as a vector-score proxy.
 * This runs locally without AWS credentials.
 */
function vectorScoreProxy(
  query: string,
  chunkIdx: number,
  index: BM25Index
): number {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return 0;

  const N = index.chunks.length;
  if (N === 0) return 0;

  const queryTF: Record<string, number> = {};
  for (const t of queryTokens) {
    queryTF[t] = (queryTF[t] ?? 0) + 1;
  }

  let dot = 0;
  let queryMag = 0;
  let docMag = 0;

  for (const [term, qTF] of Object.entries(queryTF)) {
    const df = index.documentFrequencies[term] ?? 0;
    if (df === 0) continue;

    const idf = Math.log((N + 1) / (df + 1)) + 1;
    const qWeight = (qTF / queryTokens.length) * idf;

    const dTF = index.termFrequencies[term]?.[chunkIdx] ?? 0;
    let docLen = 0;
    for (const freqs of Object.values(index.termFrequencies)) {
      docLen += freqs[chunkIdx] ?? 0;
    }
    const dWeight = docLen > 0 ? (dTF / docLen) * idf : 0;

    dot += qWeight * dWeight;
    queryMag += qWeight * qWeight;
    docMag += dWeight * dWeight;
  }

  if (queryMag === 0 || docMag === 0) return 0;
  return dot / (Math.sqrt(queryMag) * Math.sqrt(docMag));
}

/** Coverage of unique non-stopword query tokens across top results */
function computeCoverage(queryTokens: string[], results: ScoredChunk[]): number {
  const uniqueLower = [...new Set(queryTokens.map((t) => t.toLowerCase()))].filter(
    (t) => !STOPWORDS.has(t)
  );
  const total = Math.max(uniqueLower.length, 1);
  const matched = new Set<string>();
  for (const sc of results) {
    const text =
      `${sc.chunk.text} ${sc.chunk.title} ${sc.chunk.errorCodes.join(" ")}`.toLowerCase();
    for (const token of uniqueLower) {
      if (text.includes(token)) matched.add(token);
    }
  }
  return matched.size / total;
}

/** Confidence from raw scores and query-term coverage — never from RRF rank alone */
function computeConfidence(
  eligibleResults: ScoredChunk[],
  queryTokens: string[]
): ConfidenceLevel {
  if (eligibleResults.length === 0) return "low";
  const top1 = eligibleResults[0];

  if (top1.bm25Score < 1.5 && top1.vectorScore < 0.3) return "low";

  const coverage = computeCoverage(queryTokens, eligibleResults);
  if (coverage < 0.25 && top1.vectorScore < 0.45) return "low";

  const strongMatch =
    top1.bm25Score >= 4.0 ||
    top1.vectorScore >= 0.55 ||
    (top1.bm25Score >= 2.0 && top1.vectorScore >= 0.35);
  if (strongMatch && coverage >= 0.5) return "high";

  return "medium";
}

/** Prune trailing weak citations from a topK-sorted list */
function pruneTrailing(chunks: ScoredChunk[]): ScoredChunk[] {
  if (chunks.length <= 1) return chunks;
  const top1 = chunks[0];
  return chunks.filter((sc, idx) => {
    if (idx === 0) return true;
    const belowRawFloor =
      sc.bm25Score < MIN_BM25_RELEVANCE && sc.vectorScore < MIN_VECTOR_RELEVANCE;
    if (!belowRawFloor) return true;
    const belowBM25Ratio =
      top1.bm25Score > 0 ? sc.bm25Score < 0.4 * top1.bm25Score : true;
    const belowVectorRatio =
      top1.vectorScore > 0 ? sc.vectorScore < 0.4 * top1.vectorScore : true;
    return !(belowBM25Ratio && belowVectorRatio);
  });
}

export async function hybridRetrieve(params: {
  query: string;
  serviceFilter?: string;
  mode?: RetrievalMode;
  topK?: number;
}): Promise<RetrievalResult> {
  const { query, serviceFilter, mode = "hybrid", topK = 5 } = params;
  const startMs = Date.now();

  let index = loadIndex();

  if (index.chunks.length === 0) {
    const runbookPaths = [
      path.join(process.cwd(), "data/runbooks"),
      path.join(process.cwd(), "../data/runbooks"),
    ];

    for (const rDir of runbookPaths) {
      if (fs.existsSync(rDir)) {
        const { parseAllRunbooks } = await import("@/lib/runbooks/parser");
        const chunks = parseAllRunbooks(rDir);
        index = buildBM25Index(chunks);
        break;
      }
    }
  }

  const allChunks = index.chunks;
  const totalChunks = allChunks.length;

  const filteredIndices: number[] = [];
  for (let i = 0; i < totalChunks; i++) {
    if (!serviceFilter || serviceFilter === "all" || allChunks[i].service === serviceFilter) {
      filteredIndices.push(i);
    }
  }

  if (filteredIndices.length === 0) {
    return { chunks: [], confidence: "low", mode, retrievalMs: Date.now() - startMs };
  }

  const queryTokens = tokenize(query);

  // --- BM25 scores: assign 1-based ranks ONLY to chunks with bm25Score > 0 ---
  const bm25Results = bm25RankAll(query, index, serviceFilter);
  const bm25ScoreMap = new Map<number, number>();
  for (const { chunkIdx, score } of bm25Results) {
    bm25ScoreMap.set(chunkIdx, score);
  }
  const bm25RankMap = new Map<number, number>();
  let bm25RankCounter = 1;
  for (const { chunkIdx, score } of bm25Results) {
    if (score > 0) {
      bm25RankMap.set(chunkIdx, bm25RankCounter++);
    }
  }

  // --- Vector (proxy) scores: assign 1-based ranks ONLY to chunks with vectorScore >= MIN_VECTOR_SCORE ---
  const vectorScoreArr: Array<{ chunkIdx: number; score: number }> = filteredIndices.map((i) => ({
    chunkIdx: i,
    score: vectorScoreProxy(query, i, index),
  }));
  vectorScoreArr.sort((a, b) => b.score - a.score);
  const vectorScoreMap = new Map<number, number>();
  const vectorRankMap = new Map<number, number>();
  let vectorRankCounter = 1;
  for (const { chunkIdx, score } of vectorScoreArr) {
    vectorScoreMap.set(chunkIdx, score);
    if (score >= MIN_VECTOR_SCORE) {
      vectorRankMap.set(chunkIdx, vectorRankCounter++);
    }
  }

  let scoredChunks: ScoredChunk[];

  if (mode === "bm25") {
    scoredChunks = filteredIndices
      .filter((i) => (bm25ScoreMap.get(i) ?? 0) > 0)
      .map((i) => {
        const bs = bm25ScoreMap.get(i) ?? 0;
        return {
          chunk: allChunks[i],
          chunkIdx: i,
          bm25Score: bs,
          vectorScore: 0,
          rrfScore: bs,
          bm25Rank: bm25RankMap.get(i) ?? 0,
          vectorRank: 0,
          finalRank: 0,
        };
      });
    scoredChunks.sort((a, b) => b.rrfScore - a.rrfScore);
  } else if (mode === "vector") {
    scoredChunks = filteredIndices
      .filter((i) => (vectorScoreMap.get(i) ?? 0) >= MIN_VECTOR_SCORE)
      .map((i) => {
        const vs = vectorScoreMap.get(i) ?? 0;
        return {
          chunk: allChunks[i],
          chunkIdx: i,
          bm25Score: 0,
          vectorScore: vs,
          rrfScore: vs,
          bm25Rank: 0,
          vectorRank: vectorRankMap.get(i) ?? 0,
          finalRank: 0,
        };
      });
    scoredChunks.sort((a, b) => b.rrfScore - a.rrfScore);
  } else {
    // hybrid: RRF fusion — exclude chunks failing BOTH floors
    scoredChunks = filteredIndices
      .filter((i) => {
        const bs = bm25ScoreMap.get(i) ?? 0;
        const vs = vectorScoreMap.get(i) ?? 0;
        return bs > 0 || vs >= MIN_VECTOR_SCORE;
      })
      .map((i) => {
        const bs = bm25ScoreMap.get(i) ?? 0;
        const vs = vectorScoreMap.get(i) ?? 0;
        const bRank = bm25RankMap.get(i);
        const vRank = vectorRankMap.get(i);
        const rrfBM25 = bRank !== undefined ? 1 / (RRF_K + bRank) : 0;
        const rrfVector = vRank !== undefined ? 1 / (RRF_K + vRank) : 0;
        return {
          chunk: allChunks[i],
          chunkIdx: i,
          bm25Score: bs,
          vectorScore: vs,
          rrfScore: rrfBM25 + rrfVector,
          bm25Rank: bRank ?? 0,
          vectorRank: vRank ?? 0,
          finalRank: 0,
        };
      });
    scoredChunks.sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        b.bm25Score - a.bm25Score ||
        b.vectorScore - a.vectorScore
    );
  }

  if (scoredChunks.length === 0) {
    return { chunks: [], confidence: "low", mode, retrievalMs: Date.now() - startMs };
  }

  scoredChunks.forEach((sc, idx) => {
    sc.finalRank = idx + 1;
  });

  const prunedChunks = pruneTrailing(scoredChunks.slice(0, topK));
  const confidence = computeConfidence(prunedChunks, queryTokens);

  return {
    chunks: prunedChunks,
    confidence,
    mode,
    retrievalMs: Date.now() - startMs,
  };
}
