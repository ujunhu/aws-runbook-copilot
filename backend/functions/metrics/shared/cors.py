import re as _re

_CORS_EXACT = {"http://localhost:3000"}
_CORS_PATTERN = _re.compile(r"^https://[a-z0-9-]+\.vercel\.app$")


def cors_headers(origin: str | None) -> dict:
    """Return CORS headers only for allowed origins; empty dict otherwise."""
    if origin and (origin in _CORS_EXACT or _CORS_PATTERN.match(origin)):
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Headers": "Content-Type, X-Api-Key",
            "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        }
    return {}


def preflight_response(origin: str | None) -> dict:
    """204 preflight response for OPTIONS requests."""
    return {
        "statusCode": 204,
        "headers": cors_headers(origin),
        "body": "",
    }
