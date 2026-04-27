locals {
  name = var.project_name
}

# ── S3: LanceDB index storage ──────────────────────────────────────────────────

resource "aws_s3_bucket" "lancedb" {
  bucket = "${local.name}-lancedb-${data.aws_caller_identity.current.account_id}"

  tags = {
    Project = local.name
  }
}

resource "aws_s3_bucket_versioning" "lancedb" {
  bucket = aws_s3_bucket.lancedb.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "lancedb" {
  bucket                  = aws_s3_bucket.lancedb.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# ── IAM: Lambda execution role ─────────────────────────────────────────────────

data "aws_caller_identity" "current" {}

resource "aws_iam_role" "lambda_exec" {
  name = "${local.name}-lambda-exec"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = {
    Project = local.name
  }
}

resource "aws_iam_role_policy" "lambda_exec_policy" {
  name = "${local.name}-lambda-policy"
  role = aws_iam_role.lambda_exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # LanceDB index download
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:HeadObject", "s3:PutObject"]
        Resource = "${aws_s3_bucket.lancedb.arn}/*"
      },
      {
        # CloudWatch self-metrics (percentile stats require GetMetricData, not GetMetricStatistics)
        Effect   = "Allow"
        Action   = ["cloudwatch:GetMetricData"]
        Resource = "*"
      },
      {
        # Bedrock: Claude 3.5 Haiku + Titan Embeddings
        Effect   = "Allow"
        Action   = ["bedrock:InvokeModel"]
        Resource = [
          "arn:aws:bedrock:${var.aws_region}::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0",
          "arn:aws:bedrock:${var.aws_region}::foundation-model/amazon.titan-embed-text-v2:0",
        ]
      },
      {
        # CloudWatch Logs (Lambda runtime writes here automatically)
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/${local.name}-*:*"
      },
    ]
  })
}

# ── CloudWatch log groups (pre-create so retention is set before first invoke) ─

resource "aws_cloudwatch_log_group" "chat" {
  name              = "/aws/lambda/${local.name}-chat"
  retention_in_days = 30

  tags = {
    Project = local.name
  }
}

resource "aws_cloudwatch_log_group" "metrics" {
  name              = "/aws/lambda/${local.name}-metrics"
  retention_in_days = 30

  tags = {
    Project = local.name
  }
}
