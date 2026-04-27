import json
from cors import cors_headers


def error_response(status: int, message: str, origin: str | None = None) -> dict:
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", **cors_headers(origin)},
        "body": json.dumps({"error": message}),
    }
