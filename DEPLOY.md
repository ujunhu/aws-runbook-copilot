# Deploy Guide

## Prerequisites

- AWS CLI configured (`aws sts get-caller-identity` works)
- Terraform >= 1.5
- AWS SAM CLI (`sam --version`)
- An existing S3 bucket for Terraform remote state (create once manually)

---

## 1. Provision infrastructure (Terraform)

```bash
cd infra/

# Initialize with remote state config (run once)
terraform init \
  -backend-config="bucket=<your-tf-state-bucket>" \
  -backend-config="key=recruiter-assistant/terraform.tfstate" \
  -backend-config="region=us-east-1"

terraform plan -var="state_bucket=<your-tf-state-bucket>"
terraform apply -var="state_bucket=<your-tf-state-bucket>"
```

Note the outputs — you'll need them for SAM:
```
lancedb_bucket_name       = "recruiter-assistant-lancedb-<account-id>"
lambda_execution_role_arn = "arn:aws:iam::<account-id>:role/recruiter-assistant-lambda-exec"
```

---

## 2. Generate API key

```bash
openssl rand -hex 32
# Save this value — you'll need it for SAM and Vercel
```

---

## 3. Verify Bedrock model availability

```bash
aws bedrock list-foundation-models --region us-east-1 \
  --query "modelSummaries[?modelId=='anthropic.claude-3-5-haiku-20241022-v1:0']"
```

If not available, switch to `us-west-2` in all config before proceeding.

---

## 4. Deploy Lambda + API Gateway (SAM)

```bash
cd backend/

sam build

sam deploy \
  --stack-name recruiter-assistant \
  --region us-east-1 \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    S3BucketName=<lancedb_bucket_name> \
    LambdaExecutionRoleArn=<lambda_execution_role_arn> \
    ApiKey=<your-api-key>
```

Note the output:
```
ApiGatewayEndpoint = https://<id>.execute-api.us-east-1.amazonaws.com/prod
```

---

## 5. Run ingest

Place your source files in `data/`:
- `data/resume.md`
- `data/arkibuna.md`

```bash
pip install numpy boto3
python scripts/ingest.py \
  --resume data/resume.md \
  --arkibuna data/arkibuna.md \
  --aws-intern data/aws_cse_intern.md \
  --bucket <lancedb_bucket_name> \
  --region us-east-1
```

---

## 6. Configure local environment (for local dev)

```bash
cp frontend/.env.local.example frontend/.env.local
# Edit frontend/.env.local — fill in API_URL (ApiGatewayEndpoint) and API_SECRET (your key)
```

## 7. Configure Vercel (for production)

```bash
vercel env add API_URL production               # paste ApiGatewayEndpoint (server-side only)
vercel env add API_SECRET production            # paste your API key (NOT NEXT_PUBLIC_)
vercel redeploy --prod
```

Add your Vercel production domain to the CORS allowlist:
```python
# backend/shared/cors.py
_CORS_EXACT = {"http://localhost:3000", "https://your-app.vercel.app"}
```

Then redeploy SAM.

---

## 8. Verify end-to-end

```bash
# Should return 403
curl -X POST https://<id>.execute-api.us-east-1.amazonaws.com/prod/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "test"}'

# Should return 200 + widget field
curl -X POST https://<id>.execute-api.us-east-1.amazonaws.com/prod/api/chat \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: <your-api-key>" \
  -d '{"message": "What cloud experience do you have?"}'

# Run full eval
python scripts/eval_rag.py \
  --api-url https://<id>.execute-api.us-east-1.amazonaws.com/prod \
  --api-key <your-api-key> \
  --verbose
```

---

## Re-deploy after resume update

1. Update `data/resume.md` or `data/arkibuna.md`
2. Re-run `scripts/ingest.py`
3. Lambda picks up the new index on next cold start (ETag invalidation)
4. No SAM or Terraform changes needed
