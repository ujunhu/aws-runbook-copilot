output "lancedb_bucket_name" {
  description = "S3 bucket name for LanceDB index — pass to SAM as S3BucketName parameter"
  value       = aws_s3_bucket.lancedb.id
}

output "lancedb_bucket_arn" {
  description = "S3 bucket ARN for LanceDB index"
  value       = aws_s3_bucket.lancedb.arn
}

output "lambda_execution_role_arn" {
  description = "IAM role ARN for Lambda execution — pass to SAM as LambdaExecutionRoleArn parameter"
  value       = aws_iam_role.lambda_exec.arn
}
