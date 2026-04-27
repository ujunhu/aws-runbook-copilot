import hmac
import os

_API_KEY = os.environ.get("API_KEY", "")


def check_auth(event: dict) -> bool:
    """Return True if X-Api-Key header matches the configured secret."""
    headers = event.get("headers") or {}
    key = headers.get("x-api-key") or headers.get("X-Api-Key", "")
    return bool(_API_KEY) and hmac.compare_digest(key, _API_KEY)
