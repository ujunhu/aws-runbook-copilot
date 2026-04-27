"""Unit tests for ingest script — chunking, embed retry, idempotency."""

import sys
import os
import tempfile
import pytest
from unittest.mock import MagicMock, patch, call
from botocore.exceptions import ClientError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "scripts"))

from ingest import (
    chunk_resume,
    chunk_arkibuna,
    chunk_aws_intern,
    _chunk_by_paragraphs,
    embed_with_retry,
)

# ── Helpers ────────────────────────────────────────────────────────────────────


def _write_tmp(content: str) -> str:
    f = tempfile.NamedTemporaryFile(
        mode="w", suffix=".md", delete=False, encoding="utf-8"
    )
    f.write(content)
    f.close()
    return f.name


def _throttle_error():
    return ClientError(
        {"Error": {"Code": "ThrottlingException", "Message": "Rate exceeded"}},
        "InvokeModel",
    )


def _service_error():
    return ClientError(
        {"Error": {"Code": "ServiceUnavailableException", "Message": "Unavailable"}},
        "InvokeModel",
    )


def _other_error():
    return ClientError(
        {"Error": {"Code": "AccessDeniedException", "Message": "Denied"}},
        "InvokeModel",
    )


# ── TestChunking ───────────────────────────────────────────────────────────────


class TestChunking:
    def test_tiny_paragraph_merges(self):
        content = "Short para.\n\nAnother short one.\n\nFinal para that is also short."
        path = _write_tmp(content)
        chunks = _chunk_by_paragraphs(path, "test", "general", "Test")
        # All three are <100 tokens so they merge into fewer chunks
        full_text = " ".join(c["text"] for c in chunks)
        assert "Short para" in full_text
        assert "Final para" in full_text
        os.unlink(path)

    def test_large_paragraph_splits_at_sentence(self):
        # Build a paragraph of ~600 words (well over 500-token limit)
        sentence = "This is a sentence that contains exactly ten words total. "
        big_para = sentence * 60  # ~600 words
        path = _write_tmp(big_para)
        chunks = _chunk_by_paragraphs(path, "test", "general", "Test")
        # Should be split into multiple chunks
        assert len(chunks) >= 2
        # Each chunk should be ≤500 tokens
        for c in chunks:
            assert (
                len(c["text"].split()) <= 510
            )  # allow small overshoot at sentence boundary
        os.unlink(path)

    def test_chunk_metadata(self):
        path = _write_tmp(
            "A paragraph with enough words to be kept as a chunk by itself."
        )
        chunks = _chunk_by_paragraphs(
            path, "arkibuna", "marketing", "Arkibuna case study"
        )
        for c in chunks:
            assert c["source"] == "arkibuna"
            assert c["category"] == "marketing"
            assert c["title"] == "Arkibuna case study"
        os.unlink(path)

    def test_chunk_resume_sections(self):
        content = """# Junhu Woo

## Skills

Python Go AWS Kubernetes Docker Terraform large list of skills here.

## Experience

### Amazon Web Services — Cloud DevOps Intern
Seoul Korea December 2024 to June 2025 worked on many things.

## Education

George Washington University Washington DC Bachelor of Arts.
"""
        path = _write_tmp(content)
        chunks = chunk_resume(path)
        sources = [c["source"] for c in chunks]
        categories = [c["category"] for c in chunks]
        assert all(s == "resume" for s in sources)
        assert "skills" in categories
        assert "education" in categories
        # AWS/experience section should be tagged as experience
        assert "experience" in categories
        os.unlink(path)

    def test_chunk_aws_intern_by_section(self):
        content = """# AWS Internship

## Role Overview

Cloud DevOps Intern at AWS Seoul Korea December 2024 through June 2025 working on GenAI and serverless.

## Core Responsibilities

Built chatbot using Amazon Bedrock and Lambda with RAG principles for university STEM event.

## Key Learnings

Learned Kubernetes and container orchestration and serverless patterns in production.
"""
        path = _write_tmp(content)
        chunks = chunk_aws_intern(path)
        assert len(chunks) >= 3
        assert all(c["source"] == "aws_intern" for c in chunks)
        assert all(c["category"] == "experience" for c in chunks)
        headings = [c["title"] for c in chunks]
        assert any("Role" in h for h in headings)
        assert any("Responsibilit" in h for h in headings)
        os.unlink(path)

    def test_chunk_short_sections_skipped(self):
        content = """## Role Overview

Too short.

## Core Responsibilities

This section has enough words to pass the minimum token threshold and not be filtered out.
"""
        path = _write_tmp(content)
        chunks = chunk_aws_intern(path)
        titles = [c["title"] for c in chunks]
        # "Too short" should be filtered (< 10 words)
        assert not any("Role" in t for t in titles)
        assert any("Responsibilit" in t for t in titles)
        os.unlink(path)


# ── TestEmbedRetry ─────────────────────────────────────────────────────────────


class TestEmbedRetry:
    def _mock_bedrock(self, responses):
        """Build a mock bedrock client that returns responses in sequence."""
        bedrock = MagicMock()
        side_effects = []
        for r in responses:
            if isinstance(r, Exception):
                side_effects.append(r)
            else:
                import json
                import io

                body = io.BytesIO(json.dumps({"embedding": r}).encode())
                mock_resp = {"body": body}
                side_effects.append(mock_resp)
        bedrock.invoke_model.side_effect = side_effects
        return bedrock

    def test_succeeds_on_first_try(self):
        vec = [0.1] * 1024
        bedrock = self._mock_bedrock([vec])
        result = embed_with_retry(bedrock, "test text", chunk_idx=0)
        assert result == vec

    def test_succeeds_after_two_throttle_retries(self):
        vec = [0.5] * 1024
        bedrock = self._mock_bedrock([_throttle_error(), _throttle_error(), vec])
        with patch("time.sleep"):  # don't actually sleep in tests
            result = embed_with_retry(bedrock, "test text", chunk_idx=0, max_retries=3)
        assert result == vec
        assert bedrock.invoke_model.call_count == 3

    def test_retries_exhausted_raises(self):
        bedrock = self._mock_bedrock(
            [_throttle_error(), _throttle_error(), _throttle_error()]
        )
        with patch("time.sleep"):
            with pytest.raises(SystemExit):
                embed_with_retry(bedrock, "test text", chunk_idx=0, max_retries=3)

    def test_service_unavailable_retries(self):
        vec = [0.2] * 1024
        bedrock = self._mock_bedrock([_service_error(), vec])
        with patch("time.sleep"):
            result = embed_with_retry(bedrock, "test text", chunk_idx=0, max_retries=3)
        assert result == vec

    def test_non_retryable_error_raises_immediately(self):
        bedrock = self._mock_bedrock([_other_error()])
        with pytest.raises(SystemExit):
            embed_with_retry(bedrock, "test text", chunk_idx=0, max_retries=3)
        # Should not retry — only 1 call
        assert bedrock.invoke_model.call_count == 1


# ── TestIngestIdempotency ──────────────────────────────────────────────────────


class TestIngestIdempotency:
    def test_double_run_same_chunk_count(self):
        content = """## Experience

Cloud DevOps Intern at AWS Seoul Korea worked on Bedrock Lambda and GenAI systems.

## Skills

Python AWS Kubernetes Terraform Docker serverless and container orchestration platforms.
"""
        path = _write_tmp(content)
        chunks_first = chunk_aws_intern(path)
        chunks_second = chunk_aws_intern(path)
        assert len(chunks_first) == len(chunks_second)
        assert [c["text"] for c in chunks_first] == [c["text"] for c in chunks_second]
        os.unlink(path)

    def test_empty_file_produces_no_chunks(self):
        path = _write_tmp("")
        chunks = chunk_aws_intern(path)
        assert chunks == []
        os.unlink(path)

    def test_missing_file_exits(self):
        with pytest.raises(SystemExit):
            chunk_resume("/nonexistent/path/resume.md")
