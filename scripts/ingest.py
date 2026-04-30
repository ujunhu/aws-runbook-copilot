"""
Ingest script: chunk resume + Arkibuna writeup + AWS internship notes +
any extra markdown files, embed with Bedrock Titan, save as numpy .npz
index, upload to S3.

Usage:
  python scripts/ingest.py \
    --resume data/resume.md \
    --arkibuna data/arkibuna.md \
    --aws-intern data/aws_cse_intern.md \
    --docs-dir data/ \
    --bucket <s3-bucket-name> \
    --region us-east-1
"""

import argparse
import glob
import json
import os
import re
import sys
import tempfile
import time
import random

import boto3
import numpy as np
from botocore.exceptions import ClientError

EMBED_MODEL = "amazon.titan-embed-text-v2:0"
INDEX_KEY = "index.npz"


# ── Embedding ──────────────────────────────────────────────────────────────────


def embed_with_retry(
    bedrock, text: str, chunk_idx: int, max_retries: int = 3
) -> list[float]:
    for attempt in range(max_retries):
        try:
            resp = bedrock.invoke_model(
                modelId=EMBED_MODEL,
                body=json.dumps({"inputText": text}),
            )
            return json.loads(resp["body"].read())["embedding"]
        except ClientError as e:
            code = e.response["Error"]["Code"]
            if (
                code in ("ThrottlingException", "ServiceUnavailableException")
                and attempt < max_retries - 1
            ):
                time.sleep((2**attempt) + random.uniform(0, 1))
            else:
                print(
                    f"ERROR: Bedrock embedding failed after {max_retries} retries for chunk {chunk_idx}"
                )
                sys.exit(1)


# ── Chunking ───────────────────────────────────────────────────────────────────


def _approx_tokens(text: str) -> int:
    return len(text.split())


def chunk_resume(path: str) -> list[dict]:
    """Chunk resume by H2/H3 section. Each role and top-level section becomes its own chunk."""
    if not os.path.exists(path):
        print(f"ERROR: resume.md not found at {path}")
        sys.exit(1)
    text = open(path, encoding="utf-8").read()

    raw_sections = re.split(r"\n(?=#{2,3} )", text)
    chunks = []

    for section in raw_sections:
        section = section.strip()
        if not section or len(section.split()) < 10:
            continue
        first_line = section.splitlines()[0].strip()
        heading = re.sub(r"^#{2,3}\s*", "", first_line)

        heading_lower = heading.lower()
        if any(
            k in heading_lower
            for k in ("experience", "intern", "developer", "engineer", "aws", "amazon")
        ):
            category = "experience"
        elif "skill" in heading_lower:
            category = "skills"
        elif "education" in heading_lower:
            category = "education"
        elif "project" in heading_lower:
            category = "project"
        else:
            category = "general"

        chunks.append(
            {
                "text": section,
                "source": "resume",
                "category": category,
                "title": heading,
            }
        )

    print(f"  chunk_resume: {len(chunks)} sections from {path}")
    return chunks


def _chunk_by_paragraphs(
    path: str, source: str, category: str, title: str
) -> list[dict]:
    """Chunk a markdown file by paragraph. Merge <100 tokens, split >500 tokens."""
    if not os.path.exists(path):
        print(f"ERROR: {os.path.basename(path)} not found at {path}")
        sys.exit(1)
    raw = open(path, encoding="utf-8").read()
    raw_paras = [p.strip() for p in re.split(r"\n\n+", raw) if p.strip()]

    merged: list[str] = []
    pending = ""
    for para in raw_paras:
        if pending:
            combined = pending + " " + para
            if _approx_tokens(pending) < 100:
                pending = combined
                continue
            else:
                merged.append(pending)
                pending = para
        else:
            pending = para
    if pending:
        merged.append(pending)

    chunks = []
    for para in merged:
        if _approx_tokens(para) > 500:
            sentences = re.split(r"(?<=[.!?])\s+", para)
            current = ""
            for sent in sentences:
                if _approx_tokens(current + " " + sent) > 500 and current:
                    chunks.append(current.strip())
                    current = sent
                else:
                    current = (current + " " + sent).strip()
            if current:
                chunks.append(current)
        else:
            chunks.append(para)

    print(f"  chunk {source}: {len(chunks)} paragraphs from {path}")
    return [
        {"text": c, "source": source, "category": category, "title": title}
        for c in chunks
    ]


def chunk_arkibuna(path: str) -> list[dict]:
    return _chunk_by_paragraphs(path, "arkibuna", "marketing", "Arkibuna case study")


def chunk_doc(path: str) -> list[dict]:
    """Generic markdown chunker: splits by H1/H2/H3, then by paragraph within each section."""
    if not os.path.exists(path):
        print(f"ERROR: {os.path.basename(path)} not found at {path}")
        sys.exit(1)
    text = open(path, encoding="utf-8").read()
    raw_sections = re.split(r"\n(?=#{1,3} )", text)
    all_chunks: list[dict] = []
    for section in raw_sections:
        section = section.strip()
        if not section or len(section.split()) < 10:
            continue
        first_line = section.splitlines()[0].strip()
        heading = re.sub(r"^#{1,3}\s*", "", first_line)
        source = os.path.splitext(os.path.basename(path))[0]
        raw_paras = [p.strip() for p in re.split(r"\n\n+", section) if p.strip()]
        for para in raw_paras:
            if len(para.split()) < 10:
                continue
            all_chunks.append({"text": para, "source": source, "category": "doc", "title": heading})
    print(f"  chunk_doc: {len(all_chunks)} sections from {path}")
    return all_chunks


def chunk_aws_intern(path: str) -> list[dict]:
    """Chunk AWS internship notes by H2/H3 section, then by paragraph within each."""
    if not os.path.exists(path):
        print(f"ERROR: aws_cse_intern.md not found at {path}")
        sys.exit(1)
    text = open(path, encoding="utf-8").read()
    raw_sections = re.split(r"\n(?=#{2,3} )", text)
    all_chunks: list[dict] = []
    for section in raw_sections:
        section = section.strip()
        if not section or len(section.split()) < 10:
            continue
        first_line = section.splitlines()[0].strip()
        heading = re.sub(r"^#{2,3}\s*", "", first_line)
        raw_paras = [p.strip() for p in re.split(r"\n\n+", section) if p.strip()]
        for para in raw_paras:
            if len(para.split()) < 10:
                continue
            all_chunks.append(
                {
                    "text": para,
                    "source": "aws_intern",
                    "category": "experience",
                    "title": heading,
                }
            )
    print(f"  chunk_aws_intern: {len(all_chunks)} sections from {path}")
    return all_chunks


# ── Main ───────────────────────────────────────────────────────────────────────


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--resume", required=True)
    parser.add_argument("--arkibuna", required=True)
    parser.add_argument("--aws-intern", dest="aws_intern", default=None)
    parser.add_argument("--docs-dir", dest="docs_dir", default=None,
                        help="Directory of extra .md files to ingest (skips resume/arkibuna/aws_cse_intern)")
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--region", default="us-east-1")
    args = parser.parse_args()

    bedrock = boto3.client("bedrock-runtime", region_name=args.region)
    s3 = boto3.client("s3", region_name=args.region)

    all_chunks = chunk_resume(args.resume) + chunk_arkibuna(args.arkibuna)
    if args.aws_intern:
        all_chunks += chunk_aws_intern(args.aws_intern)

    if args.docs_dir:
        skip = {os.path.basename(args.resume), os.path.basename(args.arkibuna)}
        if args.aws_intern:
            skip.add(os.path.basename(args.aws_intern))
        for md_path in sorted(glob.glob(os.path.join(args.docs_dir, "*.md"))):
            if os.path.basename(md_path) in skip:
                continue
            all_chunks += chunk_doc(md_path)
    if not all_chunks:
        print("ERROR: No chunks produced — check source files")
        sys.exit(1)

    print(f"Embedding {len(all_chunks)} chunks...")
    texts = []
    embeddings = []
    for i, chunk in enumerate(all_chunks):
        if not chunk["text"].strip():
            print(f"WARNING: empty chunk '{chunk.get('title')}' — skipping")
            continue
        vec = embed_with_retry(bedrock, chunk["text"], i)
        texts.append(chunk["text"])
        embeddings.append(vec)
        print(f"  [{i+1}/{len(all_chunks)}] embedded: {chunk['title'][:50]}")

    embeddings_arr = np.array(embeddings, dtype=np.float32)
    texts_arr = np.array(texts, dtype=object)

    out_path = os.path.join(tempfile.gettempdir(), "index.npz")
    np.savez(out_path, embeddings=embeddings_arr, texts=texts_arr)
    print(f"Saved index: {len(texts)} chunks, embeddings shape {embeddings_arr.shape}")

    try:
        s3.upload_file(out_path, args.bucket, INDEX_KEY)
        print(f"Uploaded s3://{args.bucket}/{INDEX_KEY}")
    except ClientError as e:
        print(f"ERROR: S3 upload failed: {e}")
        sys.exit(1)

    print(f"Done. {len(texts)} chunks indexed.")


if __name__ == "__main__":
    main()
