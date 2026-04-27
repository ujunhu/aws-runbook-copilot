variable "project_name" {
  description = "Short name used to prefix all resources"
  type        = string
  default     = "recruiter-assistant"
}

variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-1"
}

variable "state_bucket" {
  description = "S3 bucket for Terraform remote state (must exist before first apply)"
  type        = string
}
