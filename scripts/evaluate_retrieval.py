"""
Evaluation script: runs all 18 golden QA queries across vector, bm25, and hybrid
retrieval modes, computes Hit Rate@3, MRR, and average latency, and writes
data/eval/benchmark_results.json.

Usage:
  python scripts/evaluate_retrieval.py

Requires: data/eval/golden_qa.json, data/index/chunks_index.json, data/runbooks/
"""

import json
import math
import os
import re
import time
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent
INDEX_PATH = REPO_ROOT / "data" / "index" / "chunks_index.json"
QA_PATH = REPO_ROOT / "data" / "eval" / "golden_qa.json"
OUT_PATH = REPO_ROOT / "data" / "eval" / "benchmark_results.json"

# BM25 parameters
K1 = 1.5
B = 0.75
TOP_K = 3


def tokenize(text: str) -> list[str]:
    raw = re.split(r'[\s,;:()\[\]{}<>|\\/"\'`!?@#%^&*+=~]+', text)
    tokens: list[str] = []
    for t in raw:
        t = t.strip(".-")
        if not t:
            continue
        if re.match(r"^[a-z0-9_]+$", t):
            tokens.append(t.lower())
        elif re.match(r"^[A-Z0-9_]+$", t):
            tokens.append(t)
            tokens.append(t.lower())
        else:
            tokens.append(t)
            tokens.append(t.lower())
    return [t for t in tokens if t]


def compute_doc_length(term_freqs: dict, doc_idx: int) -> int:
    total = 0
    for freq_map in term_freqs.values():
        total += freq_map.get(str(doc_idx), 0)
    return total


def bm25_score(query: str, doc_idx: int, index: dict) -> float:
    tokens = tokenize(query)
    n_docs = len(index["chunks"])
    avg_dl = index["avgDocLength"]
    term_freqs = index["termFrequencies"]
    doc_freqs = index["documentFrequencies"]
    chunk = index["chunks"][doc_idx]

    doc_len = compute_doc_length(term_freqs, doc_idx)
    score = 0.0

    for token in set(tokens):
        tf = term_freqs.get(token, {}).get(str(doc_idx), 0)
        df = doc_freqs.get(token, 0)
        if tf == 0 or df == 0:
            continue

        idf = math.log((n_docs - df + 0.5) / (df + 0.5) + 1)
        norm = tf * (K1 + 1) / (tf + K1 * (1 - B + B * (doc_len / avg_dl)))
        score += idf * norm

    # Boost for exact error code / title match
    lower_title = chunk["title"].lower()
    lower_ec = [ec.lower() for ec in chunk.get("errorCodes", [])]
    if any(t.lower() in lower_title or any(t.lower() in ec for ec in lower_ec) for t in tokens):
        if score > 0:
            score *= 1.5

    return score


def vector_score(query: str, doc_idx: int, index: dict) -> float:
    """TF-IDF cosine proxy (no Bedrock credentials required)."""
    tokens = tokenize(query)
    if not tokens:
        return 0.0

    n_docs = len(index["chunks"])
    term_freqs = index["termFrequencies"]
    doc_freqs = index["documentFrequencies"]

    query_tf: dict[str, int] = {}
    for t in tokens:
        query_tf[t] = query_tf.get(t, 0) + 1

    dot = 0.0
    q_mag = 0.0
    d_mag = 0.0

    for term, q_tf in query_tf.items():
        df = doc_freqs.get(term, 0)
        if df == 0:
            continue
        idf = math.log((n_docs + 1) / (df + 1)) + 1
        q_weight = (q_tf / len(tokens)) * idf

        d_tf = term_freqs.get(term, {}).get(str(doc_idx), 0)
        doc_len = compute_doc_length(term_freqs, doc_idx) or 1
        d_weight = (d_tf / doc_len) * idf

        dot += q_weight * d_weight
        q_mag += q_weight ** 2
        d_mag += d_weight ** 2

    if q_mag == 0 or d_mag == 0:
        return 0.0
    return dot / (math.sqrt(q_mag) * math.sqrt(d_mag))


def retrieve(
    query: str,
    service_filter: str,
    mode: str,
    index: dict,
    top_k: int = TOP_K,
) -> list[str]:
    """Returns list of chunk IDs in ranked order."""
    chunks = index["chunks"]
    n = len(chunks)

    candidates = [
        i for i, c in enumerate(chunks)
        if service_filter == "all" or c["service"] == service_filter
    ]

    if mode == "bm25":
        scores = [(i, bm25_score(query, i, index)) for i in candidates]
        scores.sort(key=lambda x: -x[1])
        return [chunks[i]["id"] for i, _ in scores[:top_k]]

    elif mode == "vector":
        scores = [(i, vector_score(query, i, index)) for i in candidates]
        scores.sort(key=lambda x: -x[1])
        return [chunks[i]["id"] for i, _ in scores[:top_k]]

    else:  # hybrid RRF
        bm25_ranked = sorted(candidates, key=lambda i: -bm25_score(query, i, index))
        vec_ranked = sorted(candidates, key=lambda i: -vector_score(query, i, index))

        bm25_rank = {idx: rank + 1 for rank, idx in enumerate(bm25_ranked)}
        vec_rank = {idx: rank + 1 for rank, idx in enumerate(vec_ranked)}
        default_rank = n + 1

        rrf_scores = {
            i: 1 / (60 + bm25_rank.get(i, default_rank)) + 1 / (60 + vec_rank.get(i, default_rank))
            for i in candidates
        }
        ranked = sorted(candidates, key=lambda i: -rrf_scores[i])
        return [chunks[i]["id"] for i in ranked[:top_k]]


def compute_metrics(
    queries: list[dict],
    mode: str,
    index: dict,
) -> dict:
    hit_count = 0
    reciprocal_ranks = []
    latencies = []

    for q in queries:
        t0 = time.perf_counter()
        ranked_ids = retrieve(q["query"], q.get("service", "all"), mode, index)
        latency_ms = (time.perf_counter() - t0) * 1000
        latencies.append(latency_ms)

        expected = set(q.get("expected_chunk_ids", []))
        hit = any(cid in expected for cid in ranked_ids)
        if hit:
            hit_count += 1

        rr = 0.0
        for rank, cid in enumerate(ranked_ids, 1):
            if cid in expected:
                rr = 1.0 / rank
                break
        reciprocal_ranks.append(rr)

    n = len(queries)
    return {
        "hit_rate_at_3": round(hit_count / n, 4) if n else 0,
        "mrr": round(sum(reciprocal_ranks) / n, 4) if n else 0,
        "avg_latency_ms": round(sum(latencies) / n, 2) if n else 0,
    }


def per_category_hit_rate(
    queries: list[dict],
    mode: str,
    index: dict,
    category: str,
) -> float:
    subset = [q for q in queries if q.get("category") == category]
    if not subset:
        return 0.0
    hits = 0
    for q in subset:
        ranked_ids = retrieve(q["query"], q.get("service", "all"), mode, index)
        expected = set(q.get("expected_chunk_ids", []))
        if any(cid in expected for cid in ranked_ids):
            hits += 1
    return round(hits / len(subset), 4)


def main() -> None:
    print(f"Loading index from {INDEX_PATH}")
    with open(INDEX_PATH) as f:
        index = json.load(f)

    print(f"Loading golden QA from {QA_PATH}")
    with open(QA_PATH) as f:
        queries = json.load(f)

    print(f"Evaluating {len(queries)} queries across 3 modes...\n")

    results: dict[str, dict] = {}
    for mode in ("vector", "bm25", "hybrid"):
        print(f"  Running mode: {mode}")
        results[mode] = compute_metrics(queries, mode, index)
        print(f"    Hit Rate@3: {results[mode]['hit_rate_at_3']}")
        print(f"    MRR:        {results[mode]['mrr']}")
        print(f"    Avg Latency:{results[mode]['avg_latency_ms']} ms")

    categories = ["exact-error", "semantic-symptom", "architecture"]
    per_cat: dict[str, dict] = {}
    for cat in categories:
        per_cat[cat] = {
            mode: per_category_hit_rate(queries, mode, index, cat)
            for mode in ("vector", "bm25", "hybrid")
        }

    output = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "queries_evaluated": len(queries),
        "results": results,
        "per_category": per_cat,
    }

    with open(OUT_PATH, "w") as f:
        json.dump(output, f, indent=2)
    print(f"\nWrote benchmark results to {OUT_PATH}")


if __name__ == "__main__":
    main()
