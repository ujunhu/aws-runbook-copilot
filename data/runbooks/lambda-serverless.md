# Lambda & Serverless Runbooks

## Lambda TooManyRequestsException — Concurrency Throttling and Reserved Limits
<!--
id: lambda-concurrency-throttling
service: lambda
error_codes: ["TooManyRequestsException", "Rate Exceeded", "429"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/lambda/latest/dg/concurrency-overview.html
-->

**Symptoms**

Lambda invocations return HTTP 429 or the SDK raises:
```
botocore.exceptions.ClientError: An error occurred (TooManyRequestsException)
  when calling the Invoke operation: Rate Exceeded
```
In CloudWatch Metrics, `Throttles` spikes while `ConcurrentExecutions` plateaus at a fixed number. Downstream services (API Gateway, SQS) accumulate errors or dead-lettered messages. Synchronous callers (API Gateway) return 502 or 503 to end users.

**Root Cause**

Lambda concurrency throttling has two layers:

1. **Account-level concurrency limit**: Default is 1,000 concurrent executions per region. All functions in the account share this pool. A single high-traffic function can starve others.
2. **Reserved concurrency on a function**: If `ReservedConcurrentExecutions` is set to a low value (or `0` to disable), the function throttles at that limit regardless of account headroom.
3. **Burst limit**: Lambda can burst to 3,000 concurrent executions (varies by region), then scales at 500 additional concurrency per minute. Sudden traffic spikes may temporarily exceed this.

**Diagnostic AWS CLI**

```bash
# 1. Check account concurrency limit and usage
aws lambda get-account-settings --region us-east-1
# TotalConcurrentExecutions shows current usage

# 2. Check reserved concurrency for a specific function
aws lambda get-function-concurrency \
  --function-name my-api-handler

# 3. View concurrency metrics in CloudWatch
aws cloudwatch get-metric-statistics \
  --namespace AWS/Lambda \
  --metric-name ConcurrentExecutions \
  --dimensions Name=FunctionName,Value=my-api-handler \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Maximum

# 4. Check throttles metric
aws cloudwatch get-metric-statistics \
  --namespace AWS/Lambda \
  --metric-name Throttles \
  --dimensions Name=FunctionName,Value=my-api-handler \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Sum

# 5. Request concurrency limit increase
aws service-quotas request-service-quota-increase \
  --service-code lambda \
  --quota-code L-B99A9384 \
  --desired-value 3000
```

**Remediation (Terraform / Config)**

Implement provisioned concurrency for predictable workloads and set reserved concurrency to protect critical functions:

```hcl
resource "aws_lambda_function" "api_handler" {
  function_name = "my-api-handler"
  runtime       = "python3.12"
  handler       = "handler.main"
  role          = aws_iam_role.lambda_exec.arn
  filename      = "function.zip"
  timeout       = 30
  memory_size   = 512
}

# Reserve concurrency to protect from account-level starvation
resource "aws_lambda_function_event_invoke_config" "api_handler" {
  function_name = aws_lambda_function.api_handler.function_name
  maximum_retry_attempts = 1
  maximum_event_age_in_seconds = 300
}

resource "aws_lambda_provisioned_concurrency_config" "api_handler" {
  function_name                  = aws_lambda_function.api_handler.function_name
  qualifier                      = aws_lambda_alias.api_handler_live.name
  provisioned_concurrent_executions = 50
}

resource "aws_appautoscaling_target" "lambda_concurrency" {
  max_capacity       = 500
  min_capacity       = 50
  resource_id        = "function:${aws_lambda_function.api_handler.function_name}:${aws_lambda_alias.api_handler_live.name}"
  scalable_dimension = "lambda:function:ProvisionedConcurrency"
  service_namespace  = "lambda"
}

resource "aws_appautoscaling_policy" "lambda_concurrency_policy" {
  name               = "lambda-concurrency-tracking"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.lambda_concurrency.resource_id
  scalable_dimension = aws_appautoscaling_target.lambda_concurrency.scalable_dimension
  service_namespace  = aws_appautoscaling_target.lambda_concurrency.service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "LambdaProvisionedConcurrencyUtilization"
    }
    target_value = 0.7
  }
}
```

For burst scenarios, implement exponential backoff with jitter in callers:
```python
import time, random
def invoke_with_retry(client, function_name, payload, max_retries=5):
    for attempt in range(max_retries):
        try:
            return client.invoke(FunctionName=function_name, Payload=payload)
        except client.exceptions.TooManyRequestsException:
            wait = (2 ** attempt) + random.uniform(0, 1)
            time.sleep(wait)
    raise Exception("Max retries exceeded")
```

---

## Lambda VPC ENI Cold Start Timeouts — Hyperplane ENI Exhaustion
<!--
id: lambda-vpc-eni-coldstart
service: lambda
error_codes: ["ENI_LIMIT_EXCEEDED", "ResourceNotFoundException", "Task timed out"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html
-->

**Symptoms**

Lambda functions configured with a VPC experience timeouts on cold starts:
```
Task timed out after 30.00 seconds
```
CloudWatch Logs show no function output before the timeout — the function never starts executing. First invocations after a period of inactivity consistently fail. CloudWatch shows `ENI_LIMIT_EXCEEDED` or VPC creation failures:
```
ResourceNotFoundException: Lambda was unable to create an ENI in the VPC
```

**Root Cause**

Lambda in a VPC uses **Hyperplane ENIs** (since 2019), which are shared across functions in the same subnet/security group combination. However, ENI creation is still bounded by:

1. **Subnet available IP space**: If the subnet CIDR is exhausted (all IPs allocated to existing resources and pending ENIs), Lambda cannot attach to the VPC.
2. **ENI per-subnet limit**: Each subnet has a maximum number of network interfaces (~250 for most instance types in the subnet).
3. **Cold start duration**: Although Hyperplane reduced cold start from seconds to milliseconds for VPC functions, the first invocation for a new execution environment still requires ENI setup. Functions with long initialization code (loading ML models, DB connection pools) compound this.
4. **Security group rule processing**: Excessive security group rules (>50 inbound/outbound) slow rule evaluation during ENI setup.

**Diagnostic AWS CLI**

```bash
# 1. Check available IP addresses in Lambda subnets
VPC_ID=vpc-0abc123
aws ec2 describe-subnets \
  --filters "Name=vpc-id,Values=$VPC_ID" \
  --query "Subnets[*].{Id:SubnetId,CIDR:CidrBlock,Available:AvailableIpAddressCount,AZ:AvailabilityZone}"

# 2. Count ENIs in a subnet
SUBNET_ID=subnet-0abc123
aws ec2 describe-network-interfaces \
  --filters "Name=subnet-id,Values=$SUBNET_ID" \
  --query "NetworkInterfaces | length(@)"

# 3. Find Lambda-created ENIs specifically
aws ec2 describe-network-interfaces \
  --filters \
    "Name=subnet-id,Values=$SUBNET_ID" \
    "Name=requester-id,Values=*lambda*" \
  --query "NetworkInterfaces[*].{Id:NetworkInterfaceId,Status:Status,Description:Description}"

# 4. Check Lambda function VPC config
aws lambda get-function-configuration \
  --function-name my-vpc-function \
  --query "VpcConfig"

# 5. Review cold start duration in X-Ray
aws xray get-service-graph \
  --start-time $(date -u -v-1H +%s) \
  --end-time $(date -u +%s)
```

**Remediation (Terraform / Config)**

Use dedicated, larger subnets for Lambda and enable provisioned concurrency to pre-warm execution environments:

```hcl
# Dedicated Lambda subnets with /24 CIDR (251 usable IPs)
resource "aws_subnet" "lambda_a" {
  vpc_id            = aws_vpc.main.id
  cidr_block        = "10.0.100.0/24"
  availability_zone = "us-east-1a"
  tags = { Name = "lambda-private-a", Purpose = "lambda" }
}

resource "aws_subnet" "lambda_b" {
  vpc_id            = aws_vpc.main.id
  cidr_block        = "10.0.101.0/24"
  availability_zone = "us-east-1b"
  tags = { Name = "lambda-private-b", Purpose = "lambda" }
}

resource "aws_lambda_function" "vpc_function" {
  function_name = "my-vpc-function"
  runtime       = "python3.12"
  handler       = "handler.main"
  role          = aws_iam_role.lambda_exec.arn
  timeout       = 60
  memory_size   = 1024

  vpc_config {
    subnet_ids         = [aws_subnet.lambda_a.id, aws_subnet.lambda_b.id]
    security_group_ids = [aws_security_group.lambda_sg.id]
  }

  # Required permissions for Hyperplane ENI management
  # Role must have: ec2:CreateNetworkInterface, ec2:DescribeNetworkInterfaces,
  #                 ec2:DeleteNetworkInterface, ec2:AssignPrivateIpAddresses
}
```

For cold start latency, initialize heavy resources outside the handler:
```python
import boto3
# Module-level initialization — reused across warm invocations
db_client = boto3.client('rds-data')
s3_client = boto3.client('s3')

def handler(event, context):
    # db_client already initialized — no cold start penalty on warm exec
    ...
```

---

## SQS Event Source Mapping Poison-Pill Retries — Dead Letter Queue Configuration
<!--
id: lambda-sqs-poison-pill
service: lambda
error_codes: ["Function error", "MessageRetentionPeriod", "maxReceiveCount"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html
-->

**Symptoms**

Lambda with an SQS event source mapping enters a retry loop. The function logs show repeated processing attempts of the same message IDs. SQS ApproximateAgeOfOldestMessage metric climbs continuously. Function error rate is elevated but no messages reach the DLQ. Eventually messages expire according to `MessageRetentionPeriod` and are silently dropped:
```
[ERROR] Function error: division by zero
Traceback: ...
Lambda will retry the batch. ReceiveCount: 47 of maxReceiveCount: 3
```

**Root Cause**

1. **DLQ not configured on the SQS queue**: Lambda's event source mapping does not automatically route failed messages to a DLQ unless the **SQS queue itself** (not the Lambda function's DLQ setting) has a `RedrivePolicy`.
2. **Batch size too large**: If a batch of 10 messages contains 1 poison-pill, Lambda fails the entire batch, causing all 10 to be retried until they all expire.
3. **`BisectBatchOnFunctionError` not enabled**: Without bisection, Lambda cannot isolate the bad message in a large batch.
4. **Function-level DLQ vs. SQS DLQ confusion**: Setting a DLQ on the Lambda function only handles async invocations from SNS/EventBridge. SQS polling is synchronous from Lambda's perspective — the SQS queue's redrive policy governs DLQ routing.

**Diagnostic AWS CLI**

```bash
# 1. Check SQS queue redrive policy (DLQ config)
QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/my-queue
aws sqs get-queue-attributes \
  --queue-url $QUEUE_URL \
  --attribute-names RedrivePolicy,ApproximateNumberOfMessages,MessageRetentionPeriod

# 2. Check Lambda event source mapping settings
aws lambda list-event-source-mappings \
  --function-name my-sqs-consumer \
  --query "EventSourceMappings[*].{Source:EventSourceArn,BatchSize:BatchSize,BisectOnError:BisectBatchOnFunctionError,MaxRetry:MaximumRetryAttempts,DLQ:DestinationConfig}"

# 3. Check DLQ message count
DLQ_URL=https://sqs.us-east-1.amazonaws.com/123456789012/my-queue-dlq
aws sqs get-queue-attributes \
  --queue-url $DLQ_URL \
  --attribute-names ApproximateNumberOfMessages

# 4. Peek at a DLQ message
aws sqs receive-message \
  --queue-url $DLQ_URL \
  --max-number-of-messages 1 \
  --attribute-names All

# 5. Check Lambda error metrics
aws cloudwatch get-metric-statistics \
  --namespace AWS/Lambda \
  --metric-name Errors \
  --dimensions Name=FunctionName,Value=my-sqs-consumer \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Sum
```

**Remediation (Terraform / Config)**

```hcl
resource "aws_sqs_queue" "dlq" {
  name                      = "my-queue-dlq"
  message_retention_seconds = 1209600  # 14 days
}

resource "aws_sqs_queue" "main" {
  name                       = "my-queue"
  visibility_timeout_seconds = 180  # Must be >= 6x Lambda timeout

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 3  # After 3 failed attempts, route to DLQ
  })
}

resource "aws_lambda_event_source_mapping" "sqs" {
  event_source_arn                   = aws_sqs_queue.main.arn
  function_name                      = aws_lambda_function.consumer.arn
  batch_size                         = 10
  maximum_batching_window_in_seconds = 5

  # Critical: enable bisection to isolate poison pills
  bisect_batch_on_function_error = true

  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = 10
  }
}
```

Update the Lambda handler to report individual item failures (partial batch failure):
```python
def handler(event, context):
    failed_items = []
    for record in event['Records']:
        try:
            process_message(record['body'])
        except Exception as e:
            print(f"Failed to process {record['messageId']}: {e}")
            failed_items.append({"itemIdentifier": record["messageId"]})
    return {"batchItemFailures": failed_items}
```

---

## Lambda Timeout and Memory Tuning — Cost vs Latency Optimization
<!--
id: lambda-timeout-memory-tuning
service: lambda
error_codes: ["Task timed out", "Runtime.ExitError", "out of memory"]
doc_type: runbook
severity: medium
reference_url: https://docs.aws.amazon.com/lambda/latest/dg/configuration-function-common.html
-->

**Symptoms**

Functions fail with:
```
REPORT RequestId: abc-123  Duration: 30000.00 ms  Billed Duration: 30000 ms
  Memory Size: 128 MB  Max Memory Used: 127 MB
Task timed out after 30.00 seconds
```
Or crash with:
```
Runtime.ExitError: RequestId: abc-123 Error: Runtime exited with error: signal: killed
out of memory: Killed process 7 (python3) total-vm:...
```
Alternatively, functions run correctly but cost more than expected because they are over-provisioned with memory but under-provisioned on timeout, or the inverse.

**Root Cause**

Lambda bills on GB-seconds (`memory_mb / 1024 * duration_seconds`). The CPU allocation scales **linearly with memory**: a 512 MB function gets 2x the CPU of a 256 MB function. This means increasing memory can paradoxically **reduce** cost if the function is CPU-bound — it finishes faster, reducing billed duration by more than the memory cost increase.

Common mistakes:
1. Default 128 MB memory for CPU-intensive workloads (pandas, ML inference, image processing).
2. 15-minute timeout set as a "safe default" with 128 MB memory — the function times out but could be fixed by adding memory/CPU.
3. No structured memory profiling — memory usage reported by Lambda in logs is the peak, not steady-state.
4. Synchronous downstream calls (HTTP, RDS) with no connection timeout, allowing network hangs to consume the full Lambda timeout.

**Diagnostic AWS CLI**

```bash
# 1. Get current function configuration
aws lambda get-function-configuration \
  --function-name my-function \
  --query "{Memory:MemorySize,Timeout:Timeout,Runtime:Runtime}"

# 2. Pull REPORT log lines to analyze duration and memory
aws logs filter-log-events \
  --log-group-name /aws/lambda/my-function \
  --filter-pattern "REPORT RequestId" \
  --start-time $(($(date +%s) - 3600))000 \
  --query "events[*].message" --output text \
  | awk '{print "Duration:",$4,"MemUsed:",$12,"MemSize:",$8}' \
  | sort -k4 -rn | head -20

# 3. Check for OOM exits (Runtime.ExitError)
aws logs filter-log-events \
  --log-group-name /aws/lambda/my-function \
  --filter-pattern "Runtime.ExitError" \
  --start-time $(($(date +%s) - 3600))000

# 4. Use Lambda Power Tuning (open source) via Step Functions
# Deploy: https://github.com/alexcasalboni/aws-lambda-power-tuning
# Or invoke the state machine directly:
aws stepfunctions start-execution \
  --state-machine-arn arn:aws:states:us-east-1:123456789012:stateMachine:powerTuningStateMachine \
  --input '{"lambdaARN":"arn:aws:lambda:...","powerValues":[128,256,512,1024,2048],"num":10,"payload":{}}'

# 5. Estimate cost savings
# Cost = (memory_gb) * (duration_ms / 1000) * $0.0000166667 per GB-second
python3 -c "
memory_mb, duration_ms, invocations = 1024, 800, 1000000
cost = (memory_mb/1024) * (duration_ms/1000) * 0.0000166667 * invocations
print(f'Monthly cost estimate: \${cost:.2f}')
"
```

**Remediation (Terraform / Config)**

```hcl
resource "aws_lambda_function" "optimized" {
  function_name = "my-function"
  runtime       = "python3.12"
  handler       = "handler.main"
  role          = aws_iam_role.lambda_exec.arn
  filename      = "function.zip"

  # Start with 512 MB for most workloads; tune with power tuning tool
  memory_size = 512
  # Set timeout = expected_p99_duration * 1.5, never default 15 minutes
  timeout     = 45

  environment {
    variables = {
      # Tune connection timeouts to be well under Lambda timeout
      DB_CONNECT_TIMEOUT  = "5"
      HTTP_REQUEST_TIMEOUT = "10"
    }
  }
}

# CloudWatch alarm on timeout errors to detect memory/timeout misconfig early
resource "aws_cloudwatch_metric_alarm" "lambda_timeout" {
  alarm_name          = "lambda-timeout-${aws_lambda_function.optimized.function_name}"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  metric_name         = "Duration"
  namespace           = "AWS/Lambda"
  period              = 60
  statistic           = "Maximum"
  threshold           = aws_lambda_function.optimized.timeout * 1000 * 0.9  # 90% of timeout
  alarm_description   = "Lambda approaching timeout threshold"
  dimensions = {
    FunctionName = aws_lambda_function.optimized.function_name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}
```

Use Lambda Insights for detailed memory and CPU profiling:
```bash
aws lambda update-function-configuration \
  --function-name my-function \
  --layers arn:aws:lambda:us-east-1:580247275435:layer:LambdaInsightsExtension:38
```

For Python functions, use `memory_profiler` decorator during development to identify peak allocation before deploying to production.
