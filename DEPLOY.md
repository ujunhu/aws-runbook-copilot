# Deploy

Deployment target: Vercel (frontend + `/api/copilot` running on Vercel's Node runtime, calling Amazon Bedrock directly). No Lambda in the hot path.

## 1. Enable the Bedrock model

Amazon Bedrock → Model access → request access to Anthropic Claude Haiku 4.5 in your region. The app uses the Cross-Region Inference Profile `us.anthropic.claude-haiku-4-5-20251001-v1:0` — the bare foundation-model ID will 400 on regional `InvokeModel`.

## 2. Create an IAM identity for the Copilot

Programmatic access user (or Vercel OIDC role) with this inline policy. Substitute `<account-id>`.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "BedrockInvokeHaiku45",
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel"],
      "Resource": [
        "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0",
        "arn:aws:bedrock:us-east-1:<account-id>:inference-profile/us.anthropic.claude-haiku-4-5-20251001-v1:0",
        "arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0",
        "arn:aws:bedrock:us-west-2:<account-id>:inference-profile/us.anthropic.claude-haiku-4-5-20251001-v1:0"
      ]
    }
  ]
}
```

Both ARN shapes are required: the foundation-model ARN (empty account segment) and the inference-profile ARN (account segment present).

## 3. Set Vercel environment variables

Project Settings → Environment Variables → Production. Set the root directory to `frontend/`.

| Var | Value |
|---|---|
| `AWS_REGION` | `us-east-1` (or the region you enabled the profile in) |
| `AWS_ACCESS_KEY_ID` | from step 2 |
| `AWS_SECRET_ACCESS_KEY` | from step 2 |
| `BEDROCK_MODEL_ID` | `us.anthropic.claude-haiku-4-5-20251001-v1:0` |

All server-side only. Do **not** prefix with `NEXT_PUBLIC_`.

## 4. Deploy and verify

Pushing to `main` triggers Vercel. Smoke-test production:

```bash
curl -s https://<your-domain>/api/copilot -XPOST -H 'Content-Type: application/json' \
  -d '{"query":"Bedrock 503 ThrottlingException exponential backoff","retrievalMode":"hybrid"}' | jq
# expect: telemetry.confidence = "high", non-empty citations[], inputTokens > 0

curl -s https://<your-domain>/api/copilot -XPOST -H 'Content-Type: application/json' \
  -d '{"query":"best sourdough bread recipe","retrievalMode":"hybrid"}' | jq
# expect: telemetry.guardrailTriggered = true, inputTokens = 0, citations[] empty
```

## Updating the runbook corpus

1. Edit `data/runbooks/*.md` (markdown with the YAML metadata block at top).
2. `python3 scripts/build_runbook_index.py` — regenerates `data/index/chunks_index.json`.
3. `python3 scripts/evaluate_retrieval.py` — refreshes `data/eval/benchmark_results.json` (served by `GET /api/benchmarks`).
4. Commit the two regenerated JSON files. Vercel redeploys on push.
