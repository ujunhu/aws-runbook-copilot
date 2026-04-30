"""
RAG chat endpoint: POST /api/chat
Body: {"message": "..."}
Response: {"response_text": "...", "widget": "none|metrics|case_study|iac"}
"""

import json
import os
import re
import sys
import time
import random
import logging

import boto3
import numpy as np
from botocore.exceptions import ClientError

sys.path.insert(0, "/var/task/shared")
from cors import cors_headers, preflight_response
from auth import check_auth
from errors import error_response

logger = logging.getLogger()
logger.setLevel(logging.INFO)

S3_BUCKET = os.environ["S3_BUCKET"]
LLM_MODEL = os.environ.get(
    "BEDROCK_LLM_MODEL", "us.anthropic.claude-haiku-4-5-20251001-v1:0"
)
EMBED_MODEL = os.environ.get("BEDROCK_EMBED_MODEL", "amazon.titan-embed-text-v2:0")
REGION = os.environ.get("AWS_REGION_NAME", "us-east-1")

INDEX_KEY = "index.npz"
INDEX_LOCAL = "/tmp/index.npz"
ETAG_LOCAL = "/tmp/index_etag"

# Lambda global — persists across warm invocations
_index: dict | None = None

_VALID_WIDGETS = {"none", "metrics", "case_study", "iac"}

SYSTEM_PROMPT = """\
You are an AI assistant representing Junhu Woo's professional background.
Answer questions about their cloud support experience, coding work, and marketing
projects using only the context provided. Be specific — cite actual project names,
technologies, and roles from the context.

If asked about something not in the context, say exactly:
"I don't have information about that in Junhu's background. Is there
something specific about their cloud infrastructure or marketing work I can help with?"

Do not speculate, extrapolate, or fabricate experience. Every claim must be traceable
to the provided context.

At the end of every response, append this JSON on its own line (do not show it to the user):
{"widget": "none"|"metrics"|"case_study"|"iac"}
- "metrics": when the recruiter asks about cloud, AWS, infrastructure, or backend work
- "case_study": when the recruiter asks about marketing, design, or the Arkibuna project
- "iac": when the recruiter asks about Terraform, IaC, or infrastructure-as-code specifically
- "none": for all other questions
"""


# ── Index loader (numpy .npz) ─────────────────────────────────────────────────


def _load_index() -> dict:
    global _index
    s3 = boto3.client("s3", region_name=REGION)
    head = s3.head_object(Bucket=S3_BUCKET, Key=INDEX_KEY)
    etag = head["ETag"]

    cached_etag = ""
    if os.path.exists(ETAG_LOCAL):
        with open(ETAG_LOCAL) as f:
            cached_etag = f.read()

    if _index is not None and cached_etag == etag:
        return _index

    s3.download_file(S3_BUCKET, INDEX_KEY, INDEX_LOCAL)
    with open(ETAG_LOCAL, "w") as f:
        f.write(etag)

    data = np.load(INDEX_LOCAL, allow_pickle=True)
    _index = {
        "embeddings": data["embeddings"].astype(np.float32),
        "texts": data["texts"].tolist(),
    }
    logger.info("Index loaded: %d chunks", len(_index["texts"]))
    return _index


def _ensure_index_loaded() -> dict:
    try:
        return _load_index()
    except ClientError as e:
        logger.error("Failed to download index: %s", e)
        raise


# ── Bedrock helpers ────────────────────────────────────────────────────────────


def _embed_with_retry(bedrock, text: str, max_retries: int = 3) -> np.ndarray:
    for attempt in range(max_retries):
        try:
            resp = bedrock.invoke_model(
                modelId=EMBED_MODEL,
                body=json.dumps({"inputText": text}),
            )
            vec = json.loads(resp["body"].read())["embedding"]
            return np.array(vec, dtype=np.float32)
        except ClientError as e:
            code = e.response["Error"]["Code"]
            if (
                code in ("ThrottlingException", "ServiceUnavailableException")
                and attempt < max_retries - 1
            ):
                time.sleep((2**attempt) + random.uniform(0, 1))
            else:
                raise


def _retrieve_context(bedrock, query: str, index: dict, top_k: int = 4) -> str:
    embeddings = index["embeddings"]
    texts = index["texts"]

    query_vec = _embed_with_retry(bedrock, query)

    # Cosine similarity
    norms = np.linalg.norm(embeddings, axis=1, keepdims=True)
    normed = embeddings / np.where(norms == 0, 1, norms)
    query_norm = query_vec / (np.linalg.norm(query_vec) or 1)
    scores = normed @ query_norm

    top_idx = np.argsort(scores)[::-1][:top_k]
    return "\n\n---\n\n".join(texts[i] for i in top_idx)


# ── Widget extraction ──────────────────────────────────────────────────────────


def _strip_fences(text: str) -> str:
    return re.sub(r"```(?:json)?\s*$", "", text, flags=re.MULTILINE).strip()


def extract_widget(raw: str) -> tuple[str, str]:
    lines = raw.strip().splitlines()
    for line in reversed(lines):
        line = line.strip().strip("`")
        if line.startswith('{"widget"'):
            try:
                data = json.loads(line)
                widget = data.get("widget", "none")
                if widget not in _VALID_WIDGETS:
                    widget = "none"
                clean = _strip_fences(raw[: raw.rfind(line)])
                return clean, widget
            except json.JSONDecodeError:
                pass
    match = re.search(r'\{"widget":\s*"(none|metrics|case_study|iac)"\}', raw)
    if match:
        widget = match.group(1)
        clean = _strip_fences(raw[: match.start()])
        return clean, widget
    return raw, "none"


# ── Main handler ───────────────────────────────────────────────────────────────


def lambda_handler(event: dict, _context) -> dict:
    origin = (event.get("headers") or {}).get("origin") or (
        event.get("headers") or {}
    ).get("Origin")
    method = event.get("httpMethod", "").upper()

    if method == "OPTIONS":
        return preflight_response(origin)

    if not check_auth(event):
        return error_response(403, "Unauthorized", origin)

    try:
        body = json.loads(event.get("body") or "{}")
        message = (body.get("message") or "").strip()
        if not message:
            return error_response(400, "message is required", origin)
    except (json.JSONDecodeError, TypeError):
        return error_response(400, "Invalid JSON body", origin)

    try:
        index = _ensure_index_loaded()
    except Exception:
        return error_response(503, "Backend warming up — try again in 10s", origin)

    bedrock = boto3.client("bedrock-runtime", region_name=REGION)

    try:
        context = _retrieve_context(bedrock, message, index)
    except ClientError as e:
        code = e.response["Error"]["Code"]
        if code in ("ThrottlingException", "ServiceUnavailableException"):
            return error_response(
                503,
                "AI is temporarily busy — please try again in a few seconds.",
                origin,
            )
        logger.error("Bedrock embed error: %s", e)
        return error_response(
            503, "AI is temporarily busy — please try again in a few seconds.", origin
        )

    user_message = (
        f"Context:\n{context}\n\nQuestion: {message}"
        if context
        else f"Question: {message}"
    )

    try:
        resp = bedrock.invoke_model(
            modelId=LLM_MODEL,
            body=json.dumps(
                {
                    "anthropic_version": "bedrock-2023-05-31",
                    "max_tokens": 1024,
                    "system": SYSTEM_PROMPT,
                    "messages": [{"role": "user", "content": user_message}],
                }
            ),
        )
        raw_text = json.loads(resp["body"].read())["content"][0]["text"]
    except ClientError as e:
        code = e.response["Error"]["Code"]
        if code in ("ThrottlingException", "ServiceUnavailableException"):
            return error_response(
                503,
                "AI is temporarily busy — please try again in a few seconds.",
                origin,
            )
        logger.error("Bedrock LLM error: %s", e)
        return error_response(500, "Something went wrong. Please try again.", origin)

    response_text, widget = extract_widget(raw_text)

    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json", **cors_headers(origin)},
        "body": json.dumps({"response_text": response_text, "widget": widget}),
    }
