"""Unit tests for metrics handler — safe_value guard, no-traffic shape."""

import sys
import os
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "shared"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "functions", "metrics"))

os.environ.setdefault("API_KEY", "test-key-abc123")
os.environ.setdefault("AWS_REGION_NAME", "us-east-1")

from handler import _safe_value, _fetch_metrics
from unittest.mock import MagicMock


class TestSafeValue:
    def _make_results(self, metric_id, values):
        return [{"Id": metric_id, "Values": values, "Timestamps": [], "StatusCode": "Complete"}]

    def test_normal(self):
        results = self._make_results("p50", [142.3])
        assert _safe_value(results, "p50") == 142.3

    def test_empty_values(self):
        results = self._make_results("p50", [])
        assert _safe_value(results, "p50") is None  # must not raise IndexError

    def test_wrong_id(self):
        results = self._make_results("p50", [100.0])
        assert _safe_value(results, "p99") is None


class TestNoTrafficResponse:
    def test_shape(self):
        mock_cw = MagicMock()
        mock_cw.get_metric_data.return_value = {
            "MetricDataResults": [
                {"Id": "p50", "Values": [], "Timestamps": [], "StatusCode": "Complete"},
                {"Id": "p99", "Values": [], "Timestamps": [], "StatusCode": "Complete"},
                {"Id": "count", "Values": [], "Timestamps": [], "StatusCode": "Complete"},
            ]
        }
        data = _fetch_metrics(mock_cw)
        assert data["no_traffic"] is True
        assert data["api_latency_p50_ms"] is None
        assert data["api_latency_p99_ms"] is None
        assert data["lambda_invocations_24h"] == 0
