# Amazon Bedrock & Generative AI Runbooks

## Bedrock 503 UNAVAILABLE and ThrottlingException — Exponential Backoff Architecture
<!--
id: bedrock-503-throttling-backoff
service: bedrock
error_codes: ["503", "ThrottlingException", "UNAVAILABLE", "ServiceUnavailableException"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/bedrock/latest/userguide/quotas.html
-->

**Symptoms**

Application calls to `bedrock-runtime` return HTTP 503 or the SDK raises:
```
botocore.exceptions.ClientError: An error occurred (ThrottlingException)
  when calling the InvokeModel operation: Too many requests, please wait before trying again.
```
Or for streaming:
```
An error occurred (ServiceUnavailableException) when calling the InvokeModelWithResponseStream:
  Service is currently unavailable. Try your request again.
```
Errors correlate with traffic spikes, peak hours, or large prompt payloads. The application falls back to errors visible to end users.

**Root Cause**

Amazon Bedrock enforces per-account, per-model **Requests Per Minute (RPM)** and **Tokens Per Minute (TPM)** quotas at the region level. These quotas vary by model family:

- Claude Haiku: ~240 RPM (default), ~300K TPM
- Claude Sonnet: ~60 RPM (default), ~200K TPM

Throttling occurs when:
1. Burst traffic exceeds RPM quotas without retry logic.
2. Large context windows (RAG with many retrieved chunks) exhaust TPM quotas even at low RPM.
3. Multiple application instances share the same account quota without coordination.
4. Cross-region inference profiles have lower effective quotas than single-region endpoints.

**Diagnostic AWS CLI**

```bash
# 1. Check current Bedrock quotas
aws service-quotas list-service-quotas \
  --service-code bedrock \
  --region us-east-1 \
  --query "Quotas[?contains(QuotaName,'Claude')].{Name:QuotaName,Value:Value,Adjustable:Adjustable}"

# 2. Check CloudWatch Bedrock throttling metrics
aws cloudwatch get-metric-statistics \
  --namespace AWS/Bedrock \
  --metric-name InvocationThrottles \
  --dimensions Name=ModelId,Value=anthropic.claude-3-haiku-20240307-v1:0 \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Sum

# 3. Check token usage
aws cloudwatch get-metric-statistics \
  --namespace AWS/Bedrock \
  --metric-name InputTokenCount \
  --dimensions Name=ModelId,Value=anthropic.claude-3-haiku-20240307-v1:0 \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Sum

# 4. Request quota increase
aws service-quotas request-service-quota-increase \
  --service-code bedrock \
  --quota-code L-XXXXXXXX \
  --desired-value 500 \
  --region us-east-1

# 5. Check cross-region inference profile availability
aws bedrock list-inference-profiles \
  --query "inferenceProfileSummaries[?type=='SYSTEM_DEFINED'].{Name:inferenceProfileName,Id:inferenceProfileId}"
```

**Remediation (Terraform / Config)**

Implement exponential backoff with jitter and cross-region failover:

```python
import boto3, time, random, logging
from botocore.config import Config

logger = logging.getLogger(__name__)

REGION_PRIORITY = ["us-east-1", "us-west-2", "eu-west-1"]

def get_bedrock_client(region: str):
    return boto3.client(
        "bedrock-runtime",
        region_name=region,
        config=Config(
            retries={"max_attempts": 0},  # We handle retries manually
            read_timeout=120,
            connect_timeout=10,
        )
    )

def invoke_with_backoff(model_id: str, body: dict, max_retries: int = 5):
    for region_idx, region in enumerate(REGION_PRIORITY):
        client = get_bedrock_client(region)
        for attempt in range(max_retries):
            try:
                response = client.invoke_model(
                    modelId=model_id,
                    body=json.dumps(body),
                    contentType="application/json",
                    accept="application/json",
                )
                return json.loads(response["body"].read())
            except client.exceptions.ThrottlingException as e:
                if attempt == max_retries - 1:
                    logger.warning(f"Region {region} exhausted, trying next region")
                    break
                # Full jitter: sleep between 0 and 2^attempt seconds
                wait = random.uniform(0, min(60, 2 ** attempt))
                logger.info(f"Throttled on {region}, attempt {attempt+1}, waiting {wait:.1f}s")
                time.sleep(wait)
            except client.exceptions.ServiceUnavailableException:
                # Hard failover to next region immediately
                break
    raise Exception("All regions exhausted")
```

Configure CloudWatch alarms to alert before quotas are saturated:
```hcl
resource "aws_cloudwatch_metric_alarm" "bedrock_throttles" {
  alarm_name          = "bedrock-throttling-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "InvocationThrottles"
  namespace           = "AWS/Bedrock"
  period              = 60
  statistic           = "Sum"
  threshold           = 10
  dimensions = {
    ModelId = "anthropic.claude-3-haiku-20240307-v1:0"
  }
  alarm_actions = [aws_sns_topic.oncall_alerts.arn]
}
```

---

## Bedrock IAM bedrock:InvokeModel Permissions — Cross-Region and Foundation Model Access
<!--
id: bedrock-iam-invoke-permissions
service: bedrock
error_codes: ["AccessDeniedException", "bedrock:InvokeModel", "is not authorized to perform"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/bedrock/latest/userguide/security-iam.html
-->

**Symptoms**

Calls to Bedrock return:
```
An error occurred (AccessDeniedException) when calling the InvokeModel operation:
  User: arn:aws:sts::123456789012:assumed-role/lambda-exec-role/function
  is not authorized to perform: bedrock:InvokeModel on resource:
  arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-haiku-20240307-v1:0
```
Or for cross-region inference profiles:
```
AccessDeniedException: User is not authorized to perform: bedrock:InvokeModel on resource:
  arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-3-haiku...
```
The model may not appear in `list-foundation-models` output for the account.

**Root Cause**

1. **Model access not enabled**: Foundation models in Bedrock require **explicit access enablement** through the console or API per account per region. This is separate from IAM — an IAM policy alone is insufficient.
2. **Wrong resource ARN format**: The IAM policy uses a wildcard or incorrect ARN. Cross-region inference profiles have a different ARN format (`arn:aws:bedrock:REGION:ACCOUNT_ID:inference-profile/...`) compared to foundation models (`arn:aws:bedrock:REGION::foundation-model/...` — note the empty account ID segment).
3. **Cross-region invocation without profile ARN**: Invoking a model in a different region requires using an inference profile, not the foundation model ARN directly.
4. **SCP or permission boundary blocking `bedrock:InvokeModel`**.

**Diagnostic AWS CLI**

```bash
# 1. Check which models are accessible in this account/region
aws bedrock list-foundation-models \
  --region us-east-1 \
  --query "modelSummaries[?contains(modelId,'claude')].{Id:modelId,Name:modelName,Status:modelLifecycle.status}"

# 2. Check model access status specifically
aws bedrock get-foundation-model \
  --model-identifier anthropic.claude-3-haiku-20240307-v1:0 \
  --region us-east-1

# 3. Test IAM permissions
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::123456789012:role/lambda-exec-role \
  --action-names bedrock:InvokeModel \
  --resource-arns "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-haiku-20240307-v1:0"

# 4. List available inference profiles for cross-region
aws bedrock list-inference-profiles \
  --region us-east-1 \
  --query "inferenceProfileSummaries[?contains(inferenceProfileId,'claude')].{Id:inferenceProfileId,Status:status}"

# 5. Check CloudTrail for the exact denied action
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventSource,AttributeValue=bedrock.amazonaws.com \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --query "Events[?contains(CloudTrailEvent,'AccessDenied')].CloudTrailEvent" \
  --output text | python3 -m json.tool | head -50
```

**Remediation (Terraform / Config)**

Enable model access (must be done via console or API, not Terraform state):
```bash
# Request model access for Claude models
aws bedrock put-model-invocation-logging-configuration \
  --logging-config '{"cloudWatchConfig":{"logGroupName":"/aws/bedrock/modelinvocations","roleArn":"arn:aws:iam::123456789012:role/BedrockLoggingRole"}}'

# Model access is managed via console: AWS Bedrock > Model access > Manage model access
# Select Anthropic Claude models and submit request
```

IAM policy covering both foundation model and cross-region inference profile ARNs:
```hcl
resource "aws_iam_role_policy" "bedrock_invoke" {
  role = aws_iam_role.lambda_exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "BedrockFoundationModelInvoke"
        Effect = "Allow"
        Action = [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
          "bedrock:GetFoundationModel"
        ]
        Resource = [
          # Foundation model ARN — note empty account ID field
          "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-haiku-20240307-v1:0",
          "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-sonnet-20241022-v2:0",
          # Cross-region inference profile ARN — includes account ID
          "arn:aws:bedrock:us-east-1:${data.aws_caller_identity.current.account_id}:inference-profile/us.anthropic.claude-3-haiku-20240307-v1:0"
        ]
      },
      {
        Sid    = "BedrockListModels"
        Effect = "Allow"
        Action = ["bedrock:ListFoundationModels", "bedrock:ListInferenceProfiles"]
        Resource = "*"
      }
    ]
  })
}
```

---

## RAG Context Window and Token Cost Optimization on Amazon Bedrock
<!--
id: bedrock-rag-context-window-optimization
service: bedrock
error_codes: ["ValidationException", "context window exceeded", "maxTokens"]
doc_type: cost-optimization
severity: medium
reference_url: https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-anthropic-claude-messages.html
-->

**Symptoms**

RAG pipeline calls fail with:
```
ValidationException: The model returned the following errors: prompt is too long: 203847 tokens > 200000 max
```
Or response quality degrades — the model ignores context in long prompts ("lost in the middle" problem). Monthly Bedrock bills are unexpectedly high, with token usage far exceeding expectations based on user query volume.

**Root Cause**

RAG systems commonly over-retrieve: fetching 20 chunks of 1,000 tokens each (20,000 input tokens) when 3–5 chunks would suffice. At Claude Haiku pricing ($0.00025/1K input tokens), 1 million queries with 20K token contexts costs $5,000/month vs. $750 with 3K token contexts. Additionally:

1. **No chunk deduplication**: Overlapping embeddings return the same source passage in multiple retrieved chunks, inflating token count with redundant content.
2. **No reranking**: Top-k retrieval by cosine similarity alone may include low-relevance chunks that add noise and tokens.
3. **System prompt bloat**: Static system prompts exceeding 2,000 tokens repeated on every call.
4. **maxTokens not set**: Output tokens default to the model maximum, billing for unused output capacity.

**Diagnostic AWS CLI**

```bash
# 1. Check CloudWatch token metrics per model
aws cloudwatch get-metric-statistics \
  --namespace AWS/Bedrock \
  --metric-name InputTokenCount \
  --dimensions Name=ModelId,Value=anthropic.claude-3-haiku-20240307-v1:0 \
  --start-time $(date -u -v-24H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 3600 --statistics Sum

# 2. Enable model invocation logging to analyze prompt sizes
aws bedrock put-model-invocation-logging-configuration \
  --logging-config '{
    "cloudWatchConfig": {
      "logGroupName": "/aws/bedrock/model-invocations",
      "roleArn": "arn:aws:iam::123456789012:role/BedrockLogging",
      "largeDataDeliveryS3Config": {
        "bucketName": "my-bedrock-logs",
        "keyPrefix": "invocations/"
      }
    },
    "s3Config": {
      "bucketName": "my-bedrock-logs",
      "keyPrefix": "full-payloads/"
    }
  }'

# 3. Query log insights for average token usage
aws logs start-query \
  --log-group-name /aws/bedrock/model-invocations \
  --start-time $(($(date +%s) - 86400)) \
  --end-time $(date +%s) \
  --query-string 'fields @timestamp, input.inputTokenCount, output.outputTokenCount | stats avg(input.inputTokenCount), avg(output.outputTokenCount), sum(input.inputTokenCount) by bin(1h)'

# 4. Estimate monthly cost
python3 -c "
daily_queries = 10000
avg_input_tokens = 15000
avg_output_tokens = 500
haiku_input_price = 0.00025 / 1000  # per token
haiku_output_price = 0.00125 / 1000  # per token
daily_cost = daily_queries * (avg_input_tokens * haiku_input_price + avg_output_tokens * haiku_output_price)
print(f'Daily: \${daily_cost:.2f}, Monthly: \${daily_cost*30:.2f}')
"
```

**Remediation (Terraform / Config)**

Optimize the RAG pipeline for token efficiency:

```python
import boto3, json
from typing import List

bedrock = boto3.client("bedrock-runtime", region_name="us-east-1")

SYSTEM_PROMPT = """You are a helpful AWS support assistant. Answer questions using only the provided context. Be concise."""

def build_optimized_prompt(query: str, chunks: List[str], max_context_tokens: int = 3000) -> dict:
    # Deduplicate chunks
    seen = set()
    unique_chunks = []
    for chunk in chunks:
        signature = chunk[:100]  # First 100 chars as dedup key
        if signature not in seen:
            seen.add(signature)
            unique_chunks.append(chunk)

    # Truncate context to budget (rough estimate: 1 token ~= 4 chars)
    context_parts = []
    total_chars = 0
    char_budget = max_context_tokens * 4
    for chunk in unique_chunks:
        if total_chars + len(chunk) > char_budget:
            break
        context_parts.append(chunk)
        total_chars += len(chunk)

    context = "\n\n---\n\n".join(context_parts)

    return {
        "anthropic_version": "bedrock-2023-05-31",
        "max_tokens": 512,  # Explicit output limit — do not omit
        "system": SYSTEM_PROMPT,
        "messages": [{
            "role": "user",
            "content": f"<context>\n{context}\n</context>\n\nQuestion: {query}"
        }]
    }

def invoke_rag(query: str, chunks: List[str]) -> str:
    body = build_optimized_prompt(query, chunks)
    response = bedrock.invoke_model(
        modelId="anthropic.claude-3-haiku-20240307-v1:0",
        body=json.dumps(body),
        contentType="application/json",
        accept="application/json",
    )
    result = json.loads(response["body"].read())
    return result["content"][0]["text"]
```

For Bedrock Knowledge Bases, tune `numberOfResults` to retrieve fewer but higher-quality chunks:
```python
kb_client = boto3.client("bedrock-agent-runtime", region_name="us-east-1")
response = kb_client.retrieve(
    knowledgeBaseId="XXXXXXXXXX",
    retrievalQuery={"text": query},
    retrievalConfiguration={
        "vectorSearchConfiguration": {
            "numberOfResults": 5,          # Reduced from default 10
            "overrideSearchType": "HYBRID", # Semantic + keyword for precision
            "filter": {
                "equals": {
                    "key": "service",
                    "value": "s3"           # Metadata filter to narrow results
                }
            }
        }
    }
)
```

---

## Bedrock Knowledge Base Retrieval Failures — S3 Sync and Embedding Errors
<!--
id: bedrock-knowledge-base-retrieval-failure
service: bedrock
error_codes: ["InternalServerException", "ResourceNotFoundException", "DataSourceSyncJobStatus.FAILED"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/bedrock/latest/userguide/knowledge-base-troubleshooting.html
-->

**Symptoms**

Knowledge Base `Retrieve` calls return empty results despite documents being present in S3:
```python
# Empty results despite documents existing
response['retrievalResults'] == []
```
Or data source sync jobs fail:
```
DataSourceSyncJobStatus: FAILED
FailureReasons: [
  "InternalServerException: Failed to embed document: file.pdf",
  "ResourceNotFoundException: S3 object not found: s3://my-bucket/docs/file.pdf"
]
```
Bedrock console shows the Knowledge Base data source status as `AVAILABLE` but sync timestamp is stale.

**Root Cause**

1. **S3 bucket policy denies Bedrock service principal**: The Knowledge Base execution role or the S3 bucket policy blocks `s3:GetObject` for `bedrock.amazonaws.com`.
2. **Document format unsupported**: Bedrock Knowledge Bases support PDF, TXT, HTML, Markdown, Word (.docx), CSV. Embedded images in PDFs, password-protected files, or corrupted files cause silent embedding failures.
3. **Vector store out of sync**: The OpenSearch Serverless or Aurora PostgreSQL pgvector index was modified externally, breaking the schema Bedrock expects.
4. **Embedding model quota exceeded**: The Titan Embed Text v2 model has its own TPM quota. If document ingestion exceeds it, partial sync succeeds and the job fails without a clear user-visible error.
5. **Chunking strategy mismatch**: The chunking configuration was changed after initial sync, leaving old chunks with the previous metadata schema in the vector store.

**Diagnostic AWS CLI**

```bash
# 1. Check sync job status and failure reasons
KB_ID=XXXXXXXXXX
DS_ID=YYYYYYYYYY
aws bedrock-agent list-ingestion-jobs \
  --knowledge-base-id $KB_ID \
  --data-source-id $DS_ID \
  --sort-by STARTED_AT \
  --sort-order DESCENDING \
  --query "ingestionJobSummaries[0].{Status:status,Started:startedAt,Stopped:stoppedAt,Failed:statistics.numberOfDocumentsFailed}"

# 2. Get detailed ingestion job info
JOB_ID=$(aws bedrock-agent list-ingestion-jobs \
  --knowledge-base-id $KB_ID \
  --data-source-id $DS_ID \
  --query "ingestionJobSummaries[0].ingestionJobId" --output text)

aws bedrock-agent get-ingestion-job \
  --knowledge-base-id $KB_ID \
  --data-source-id $DS_ID \
  --ingestion-job-id $JOB_ID

# 3. Test the execution role's S3 access
EXEC_ROLE_ARN=$(aws bedrock-agent get-knowledge-base \
  --knowledge-base-id $KB_ID \
  --query "knowledgeBase.roleArn" --output text)

aws iam simulate-principal-policy \
  --policy-source-arn $EXEC_ROLE_ARN \
  --action-names s3:GetObject s3:ListBucket \
  --resource-arns "arn:aws:s3:::my-kb-bucket" "arn:aws:s3:::my-kb-bucket/*"

# 4. Test retrieval directly
aws bedrock-agent-runtime retrieve \
  --knowledge-base-id $KB_ID \
  --retrieval-query '{"text":"test query"}' \
  --retrieval-configuration '{"vectorSearchConfiguration":{"numberOfResults":5}}'

# 5. Trigger a manual sync
aws bedrock-agent start-ingestion-job \
  --knowledge-base-id $KB_ID \
  --data-source-id $DS_ID
```

**Remediation (Terraform / Config)**

Fix the execution role and S3 bucket policy:

```hcl
resource "aws_iam_role" "kb_execution" {
  name = "BedrockKnowledgeBaseRole"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "bedrock.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = data.aws_caller_identity.current.account_id
        }
        ArnLike = {
          "aws:SourceArn" = "arn:aws:bedrock:us-east-1:${data.aws_caller_identity.current.account_id}:knowledge-base/*"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "kb_permissions" {
  role = aws_iam_role.kb_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "S3Access"
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:ListBucket"]
        Resource = [
          aws_s3_bucket.knowledge_base_docs.arn,
          "${aws_s3_bucket.knowledge_base_docs.arn}/*"
        ]
      },
      {
        Sid    = "BedrockEmbedding"
        Effect = "Allow"
        Action = ["bedrock:InvokeModel"]
        Resource = "arn:aws:bedrock:us-east-1::foundation-model/amazon.titan-embed-text-v2:0"
      },
      {
        Sid    = "OpenSearchAccess"
        Effect = "Allow"
        Action = ["aoss:APIAccessAll"]
        Resource = aws_opensearchserverless_collection.kb_vectors.arn
      }
    ]
  })
}
```

S3 bucket policy allowing Bedrock:
```hcl
resource "aws_s3_bucket_policy" "kb_docs" {
  bucket = aws_s3_bucket.knowledge_base_docs.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid    = "BedrockKBAccess"
      Effect = "Allow"
      Principal = { AWS = aws_iam_role.kb_execution.arn }
      Action   = ["s3:GetObject", "s3:ListBucket"]
      Resource = [
        aws_s3_bucket.knowledge_base_docs.arn,
        "${aws_s3_bucket.knowledge_base_docs.arn}/*"
      ]
    }]
  })
}
```

For failed documents, check content integrity:
```bash
# List files that failed to embed from S3
aws s3 ls s3://my-kb-bucket/ --recursive \
  | awk '{print $4}' \
  | while read f; do
      aws s3api head-object --bucket my-kb-bucket --key "$f" \
        --query "{Key:'$f',Size:ContentLength,Type:ContentType}"
    done

# Re-upload a corrected file and trigger sync
aws s3 cp corrected-document.pdf s3://my-kb-bucket/docs/corrected-document.pdf
aws bedrock-agent start-ingestion-job \
  --knowledge-base-id $KB_ID \
  --data-source-id $DS_ID
```
