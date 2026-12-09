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

  // If no pre-built index exists, return an empty index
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

  // Build query TF vector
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
    // Compute doc length for normalization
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

const STOPWORD_MAX_LEN = 2;

/** Determine confidence level using score thresholds, query-term coverage, and rank-1 dominance */
function computeConfidence(
  topScore: number,
  chunks: ScoredChunk[],
  query: string
): ConfidenceLevel {
  if (topScore <= 0.008) return "low";
  if (topScore <= 0.015) return "medium";

  if (chunks.length === 0) return "medium";

  // Query-term coverage: fraction of meaningful query tokens found in top-1 chunk
  const queryTerms = [...new Set(tokenize(query).filter((t) => t.length > STOPWORD_MAX_LEN))];
  if (queryTerms.length > 0) {
    const topContent = (
      chunks[0].chunk.text +
      " " +
      chunks[0].chunk.title +
      " " +
      chunks[0].chunk.errorCodes.join(" ")
    ).toLowerCase();
    const matchCount = queryTerms.filter((t) => topContent.includes(t.toLowerCase())).length;
    const coverage = matchCount / queryTerms.length;
    const minCoverage = queryTerms.length === 1 ? 1.0 : 0.6;
    if (coverage < minCoverage) return "medium";
  }

  // Top-1 dominance: top score must be meaningfully ahead of rank-2
  if (chunks.length >= 2) {
    const secondScore = chunks[1].rrfScore;
    if (secondScore > 0 && topScore < secondScore * 1.15) return "medium";
  }

  return "high";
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

  // If no pre-built index, build one on the fly from runbooks
  if (index.chunks.length === 0) {
    // Try to load runbooks from disk
    const runbookPaths = [
      path.join(process.cwd(), "data/runbooks"),
      path.join(process.cwd(), "../data/runbooks"),
    ];

    for (const rDir of runbookPaths) {
      if (fs.existsSync(rDir)) {
        // Dynamic import to avoid bundling fs-dependent parser on client
        const { parseAllRunbooks } = await import("@/lib/runbooks/parser");
        const chunks = parseAllRunbooks(rDir);
        index = buildBM25Index(chunks);
        break;
      }
    }
  }

  const allChunks = index.chunks;
  const totalChunks = allChunks.length;

  // Filter indices by service
  const filteredIndices: number[] = [];
  for (let i = 0; i < totalChunks; i++) {
    if (!serviceFilter || serviceFilter === "all" || allChunks[i].service === serviceFilter) {
      filteredIndices.push(i);
    }
  }

  if (filteredIndices.length === 0) {
    return {
      chunks: [],
      confidence: "low",
      mode,
      retrievalMs: Date.now() - startMs,
    };
  }

  // --- BM25 scores ---
  const bm25Results = bm25RankAll(query, index, serviceFilter);
  const bm25ScoreMap = new Map<number, number>();
  const bm25RankMap = new Map<number, number>();
  bm25Results.forEach(({ chunkIdx, score }, rank) => {
    bm25ScoreMap.set(chunkIdx, score);
    bm25RankMap.set(chunkIdx, rank + 1);
  });

  // --- Vector (proxy) scores ---
  const vectorScores: Array<{ chunkIdx: number; score: number }> = filteredIndices.map((i) => ({
    chunkIdx: i,
    score: vectorScoreProxy(query, i, index),
  }));
  vectorScores.sort((a, b) => b.score - a.score);
  const vectorScoreMap = new Map<number, number>();
  const vectorRankMap = new Map<number, number>();
  vectorScores.forEach(({ chunkIdx, score }, rank) => {
    vectorScoreMap.set(chunkIdx, score);
    vectorRankMap.set(chunkIdx, rank + 1);
  });

  const unrankedDefault = totalChunks + 1;

  // --- Compute final scores per mode ---
  let scoredChunks: ScoredChunk[];

  if (mode === "bm25") {
    scoredChunks = filteredIndices.map((i) => {
      const bs = bm25ScoreMap.get(i) ?? 0;
      return {
        chunk: allChunks[i],
        chunkIdx: i,
        bm25Score: bs,
        vectorScore: 0,
        rrfScore: bs,
        bm25Rank: bm25RankMap.get(i) ?? unrankedDefault,
        vectorRank: unrankedDefault,
        finalRank: 0,
      };
    });
    scoredChunks.sort((a, b) => b.rrfScore - a.rrfScore);
  } else if (mode === "vector") {
    scoredChunks = filteredIndices.map((i) => {
      const vs = vectorScoreMap.get(i) ?? 0;
      return {
        chunk: allChunks[i],
        chunkIdx: i,
        bm25Score: 0,
        vectorScore: vs,
        rrfScore: vs,
        bm25Rank: unrankedDefault,
        vectorRank: vectorRankMap.get(i) ?? unrankedDefault,
        finalRank: 0,
      };
    });
    scoredChunks.sort((a, b) => b.rrfScore - a.rrfScore);
  } else {
    // hybrid: RRF fusion
    scoredChunks = filteredIndices.map((i) => {
      const bRank = bm25RankMap.get(i) ?? unrankedDefault;
      const vRank = vectorRankMap.get(i) ?? unrankedDefault;
      const rrf = 1 / (60 + bRank) + 1 / (60 + vRank);
      return {
        chunk: allChunks[i],
        chunkIdx: i,
        bm25Score: bm25ScoreMap.get(i) ?? 0,
        vectorScore: vectorScoreMap.get(i) ?? 0,
        rrfScore: rrf,
        bm25Rank: bRank,
        vectorRank: vRank,
        finalRank: 0,
      };
    });
    scoredChunks.sort((a, b) => b.rrfScore - a.rrfScore);
  }

  // Assign final ranks and trim to topK
  scoredChunks.forEach((sc, idx) => {
    sc.finalRank = idx + 1;
  });
  const topChunks = scoredChunks.slice(0, topK);

  const topScore = topChunks.length > 0 ? topChunks[0].rrfScore : 0;

  // Prune citations scoring < 40% of top-1 score; always preserve rank-1
  let prunedChunks = topChunks;
  if (topScore > 0 && topChunks.length > 0) {
    const threshold = topScore * 0.4;
    prunedChunks = topChunks.filter((sc) => sc.rrfScore >= threshold);
    if (prunedChunks.length === 0) prunedChunks = [topChunks[0]];
  }

  const confidence = computeConfidence(topScore, prunedChunks, query);

  return {
    chunks: prunedChunks,
    confidence,
    mode,
    retrievalMs: Date.now() - startMs,
  };
}
