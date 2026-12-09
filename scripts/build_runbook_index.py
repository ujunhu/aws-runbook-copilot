"""
Build BM25 index from runbook markdown files in data/runbooks/.
Writes data/index/chunks_index.json in the sparse-dict format expected by
evaluate_retrieval.py and the Next.js hybrid-retriever.ts.

Usage (from repository root):
  python scripts/build_runbook_index.py
"""

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent
RUNBOOKS_DIR = REPO_ROOT / "data" / "runbooks"
OUT_PATH = REPO_ROOT / "data" / "index" / "chunks_index.json"


def tokenize(text: str) -> list[str]:
    """Mirror of frontend/src/lib/rag/bm25.ts tokenize()."""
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


def parse_metadata(comment_block: str) -> dict | None:
    lines = [ln.strip() for ln in comment_block.split("\n")]

    def get_field(prefix: str) -> str | None:
        for line in lines:
            if line.startswith(prefix):
                return line[len(prefix):].strip()
        return None

    id_ = get_field("id:")
    service = get_field("service:")
    severity = get_field("severity:")
    if not id_ or not service or not severity:
        return None

    ec_line = get_field("error_codes:")
    error_codes: list[str] = []
    if ec_line:
        m = re.search(r"\[([^\]]*)\]", ec_line)
        if m:
            inner = m.group(1).strip()
            if inner:
                error_codes = [
                    s.strip().strip("\"'")
                    for s in inner.split(",")
                    if s.strip()
                ]

    doc_type = get_field("doc_type:") or "runbook"
    ref_url = get_field("reference_url:") or ""

    return {
        "id": id_,
        "service": service,
        "errorCodes": error_codes,
        "docType": doc_type,
        "severity": severity,
        "referenceUrl": ref_url,
    }


def parse_runbook_file(path: Path) -> list[dict]:
    content = path.read_text(encoding="utf-8")
    raw_sections = content.split("\n## ")
    chunks: list[dict] = []

    for section in raw_sections[1:]:
        nl_idx = section.find("\n")
        if nl_idx == -1:
            continue

        heading = section[:nl_idx].strip()
        body = section[nl_idx + 1:]

        comment_start = body.find("<!--")
        comment_end = body.find("-->")
        if comment_start == -1 or comment_end == -1:
            continue

        comment_block = body[comment_start + 4:comment_end]
        metadata = parse_metadata(comment_block)
        if not metadata:
            continue

        text_without_comment = (
            "## " + heading + "\n"
            + body[:comment_start]
            + body[comment_end + 3:]
        )
        text = text_without_comment.strip()

        chunks.append({
            "id": metadata["id"],
            "title": heading,
            "service": metadata["service"],
            "errorCodes": metadata["errorCodes"],
            "docType": metadata["docType"],
            "severity": metadata["severity"],
            "referenceUrl": metadata["referenceUrl"],
            "text": text,
        })

    return chunks


def build_bm25_index(chunks: list[dict]) -> dict:
    """Build sparse-dict BM25 index matching evaluate_retrieval.py format."""
    term_frequencies: dict[str, dict[str, int]] = {}
    total_length = 0

    doc_tokens_list: list[list[str]] = []
    for chunk in chunks:
        tokens = tokenize(
            chunk["text"]
            + " " + chunk["title"]
            + " " + " ".join(chunk["errorCodes"])
        )
        total_length += len(tokens)
        doc_tokens_list.append(tokens)

    for i, tokens in enumerate(doc_tokens_list):
        counts: dict[str, int] = {}
        for t in tokens:
            counts[t] = counts.get(t, 0) + 1
        for term, count in counts.items():
            if term not in term_frequencies:
                term_frequencies[term] = {}
            term_frequencies[term][str(i)] = count

    document_frequencies: dict[str, int] = {
        term: len(freqs) for term, freqs in term_frequencies.items()
    }
    avg_doc_length = total_length / len(chunks) if chunks else 0.0

    return {
        "chunks": chunks,
        "termFrequencies": term_frequencies,
        "documentFrequencies": document_frequencies,
        "avgDocLength": avg_doc_length,
    }


def main() -> None:
    all_chunks: list[dict] = []
    for md_file in sorted(RUNBOOKS_DIR.glob("*.md")):
        chunks = parse_runbook_file(md_file)
        print(f"  {md_file.name}: {len(chunks)} chunks")
        all_chunks.extend(chunks)

    if not all_chunks:
        print("ERROR: no chunks produced — check data/runbooks/")
        raise SystemExit(1)

    print(f"Total chunks: {len(all_chunks)}")
    index = build_bm25_index(all_chunks)

    OUT_PATH.write_text(json.dumps(index, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Written {OUT_PATH}")
    print("Chunk IDs:", [c["id"] for c in all_chunks])


if __name__ == "__main__":
    main()
