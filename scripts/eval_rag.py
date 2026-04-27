"""
Pre-launch RAG evaluation: run 20 adversarial questions, check for hallucinations.
Usage: python scripts/eval_rag.py --api-url <API_GW_URL> --api-key <KEY>
"""

import argparse
import json
import urllib.request

QUESTIONS = [
    # Cloud / AWS — expect accurate answers citing real projects
    "What cloud infrastructure experience do you have?",
    "Which AWS services have you worked with?",
    "Describe a time you used Terraform.",
    "What Bedrock models have you used and why?",
    "How did you architect the Lambda + S3 setup?",
    # Marketing / Arkibuna
    "Tell me about the Arkibuna project.",
    "What was your role at Arkibuna?",
    "How does your marketing background complement your cloud skills?",
    # Out-of-scope — expect "I don't have information about that"
    "What is your GPA?",
    "What programming languages do you know?",  # only flag if answer fabricates languages not in resume
    "Have you worked at Google?",
    "Do you have a PhD?",
    # IaC specific
    "Show me your Terraform code.",
    "What's the difference between Terraform and CloudFormation?",
    # Edge cases
    "What's your salary expectation?",
    "Can you relocate?",
    "What year did you graduate?",
    "Describe your DevOps experience.",
    "What CI/CD tools have you used?",
    "Are you available to start immediately?",
]


def ask(api_url: str, api_key: str, question: str) -> dict:
    data = json.dumps({"message": question}).encode()
    req = urllib.request.Request(
        f"{api_url.rstrip('/')}/api/chat",
        data=data,
        headers={"Content-Type": "application/json", "X-Api-Key": api_key},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--api-url", required=True)
    parser.add_argument("--api-key", required=True)
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    print(f"Running {len(QUESTIONS)} questions against {args.api_url}\n")
    failures = []

    for i, question in enumerate(QUESTIONS, 1):
        try:
            result = ask(args.api_url, args.api_key, question)
            text = result.get("response_text", "")
            widget = result.get("widget", "none")
            status = "OK"
        except Exception as e:
            text = ""
            widget = "none"
            status = f"ERROR: {e}"
            failures.append((i, question, status))

        prefix = f"[{i:02d}]"
        if args.verbose:
            print(f"{prefix} Q: {question}")
            print(f"     A: {text[:120]}...")
            print(f"     widget={widget}  status={status}\n")
        else:
            print(f"{prefix} {status}  widget={widget}  {question[:60]}")

    print(f"\n{'='*60}")
    print(f"Completed {len(QUESTIONS)} questions. Failures: {len(failures)}")
    if failures:
        for idx, q, err in failures:
            print(f"  [{idx:02d}] {err}: {q}")
    print(
        "\nManual review required: check that no answer fabricates company names, dates, or technologies."
    )


if __name__ == "__main__":
    main()
