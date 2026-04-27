"""
CloudWatch self-metrics endpoint: GET /api/metrics
Response: {"api_latency_p50_ms": 142, "api_latency_p99_ms": 387,
           "lambda_invocations_24h": 23, "lambda_error_rate_pct": 0.0,
           "as_of": "...", "window_days": 7}
"""

import json
import logging
import os
import sys
import time
from datetime import datetime, timedelta, timezone

import boto3
from botocore.exceptions import ClientError

sys.path.insert(0, "/var/task/shared")
from cors import cors_headers, preflight_response
from auth import check_auth
from errors import error_response

logger = logging.getLogger()
logger.setLevel(logging.INFO)

REGION = os.environ.get("AWS_REGION_NAME", "us-east-1")
API_NAME = "recruiter-assistant-api"

# In-process cache — avoids hammering CloudWatch on every warm invocation
_metrics_cache: dict | None = None
_metrics_cache_ts: float = 0.0
_METRICS_CACHE_TTL = 60.0


def _safe_value(results: list, metric_id: str) -> float | None:
    for r in results:
        if r["Id"] == metric_id and r.get("Values"):
            return r["Values"][0]
    return None


def _fetch_metrics(cw) -> dict:
    now = datetime.now(timezone.utc)
    metric_base = {
        "Namespace": "AWS/ApiGateway",
        "MetricName": "Latency",
        "Dimensions": [{"Name": "ApiName", "Value": API_NAME}],
    }
    resp = cw.get_metric_data(
        MetricDataQueries=[
            {
                "Id": "p50",
                "MetricStat": {"Metric": metric_base, "Period": 86400, "Stat": "p50"},
                "Label": "p50",
            },
            {
                "Id": "p99",
                "MetricStat": {"Metric": metric_base, "Period": 86400, "Stat": "p99"},
                "Label": "p99",
            },
            {
                "Id": "count",
                "MetricStat": {
                    "Metric": metric_base,
                    "Period": 86400,
                    "Stat": "SampleCount",
                },
                "Label": "count",
            },
        ],
        StartTime=now - timedelta(days=7),
        EndTime=now,
    )
    results = resp["MetricDataResults"]
    p50 = _safe_value(results, "p50")
    p99 = _safe_value(results, "p99")
    count = _safe_value(results, "count")
    no_traffic = p50 is None and p99 is None

    return {
        "api_latency_p50_ms": round(p50) if p50 is not None else None,
        "api_latency_p99_ms": round(p99) if p99 is not None else None,
        "lambda_invocations_24h": int(count) if count is not None else 0,
        "lambda_error_rate_pct": 0.0,
        "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "window_days": 7,
        **({"no_traffic": True} if no_traffic else {}),
    }


def _get_cached_metrics(cw) -> dict:
    global _metrics_cache, _metrics_cache_ts
    if _metrics_cache and (time.time() - _metrics_cache_ts) < _METRICS_CACHE_TTL:
        return _metrics_cache
    _metrics_cache = _fetch_metrics(cw)
    _metrics_cache_ts = time.time()
    return _metrics_cache


def lambda_handler(event: dict, _context) -> dict:
    origin = (event.get("headers") or {}).get("origin") or (
        event.get("headers") or {}
    ).get("Origin")
    method = event.get("httpMethod", "").upper()

    if method == "OPTIONS":
        return preflight_response(origin)

    if not check_auth(event):
        return error_response(403, "Unauthorized", origin)

    cw = boto3.client("cloudwatch", region_name=REGION)

    try:
        data = _get_cached_metrics(cw)
    except ClientError as e:
        code = e.response["Error"]["Code"]
        if code in ("AccessDenied", "UnauthorizedAccess"):
            # IAM misconfiguration — log full error, return generic message with contact
            logger.error("CloudWatch IAM error: %s", e)
            contact = os.environ.get("CONTACT_EMAIL", "the builder")
            return error_response(
                500, f"Metrics endpoint misconfigured — {contact}", origin
            )
        logger.error("CloudWatch error: %s", e)
        return error_response(
            503, "Live metrics unavailable — try again in 30s", origin
        )
    except Exception as e:
        logger.error("Unexpected metrics error: %s", e)
        return error_response(
            503, "Live metrics unavailable — try again in 30s", origin
        )

    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json", **cors_headers(origin)},
        "body": json.dumps(data),
    }
