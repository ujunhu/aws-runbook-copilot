"""Unit tests for chat handler — auth, widget extraction, CORS."""

import sys
import os
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "shared"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "functions", "chat"))

os.environ.setdefault("API_KEY", "test-key-abc123")
os.environ.setdefault("S3_BUCKET", "test-bucket")
os.environ.setdefault("BEDROCK_LLM_MODEL", "anthropic.claude-3-5-haiku-20241022-v1:0")
os.environ.setdefault("BEDROCK_EMBED_MODEL", "amazon.titan-embed-text-v2:0")
os.environ.setdefault("AWS_REGION_NAME", "us-east-1")

from handler import extract_widget
from auth import check_auth
from cors import cors_headers


def _event(key=None, origin=None):
    headers = {"origin": origin} if origin else {}
    if key:
        headers["x-api-key"] = key
    return {"headers": headers, "httpMethod": "POST"}


class TestAuth:
    def test_missing_key(self):
        assert not check_auth(_event())

    def test_wrong_key(self):
        assert not check_auth(_event(key="wrong"))

    def test_valid_key(self):
        assert check_auth(_event(key="test-key-abc123"))


class TestExtractWidget:
    def test_clean_json(self):
        raw = 'I have cloud experience.\n{"widget": "metrics"}'
        text, widget = extract_widget(raw)
        assert widget == "metrics"
        assert "cloud experience" in text
        assert '{"widget"' not in text

    def test_code_fence(self):
        raw = 'Answer text.\n```json\n{"widget": "iac"}\n```'
        text, widget = extract_widget(raw)
        assert widget == "iac"
        assert "```" not in text

    def test_regex_fallback(self):
        raw = 'Some text {"widget": "iac"} more text'
        text, widget = extract_widget(raw)
        assert widget == "iac"

    def test_missing_returns_none(self):
        raw = "No JSON tag here at all."
        text, widget = extract_widget(raw)
        assert widget == "none"
        assert text == raw


class TestCorsHeaders:
    def test_allowed_localhost(self):
        h = cors_headers("http://localhost:3000")
        assert "Access-Control-Allow-Origin" in h
        assert h["Access-Control-Allow-Origin"] == "http://localhost:3000"

    def test_allowed_vercel(self):
        h = cors_headers("https://my-app.vercel.app")
        assert "Access-Control-Allow-Origin" in h

    def test_disallowed_origin(self):
        assert cors_headers("https://evil.com") == {}

    def test_no_origin(self):
        assert cors_headers(None) == {}
