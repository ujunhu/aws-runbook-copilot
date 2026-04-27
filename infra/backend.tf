terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Remote state — run `terraform init` with -backend-config or set vars
  backend "s3" {
    # bucket and key are supplied via backend config file or CLI flags:
    #   terraform init -backend-config="bucket=<state-bucket>" \
    #                  -backend-config="key=recruiter-assistant/terraform.tfstate" \
    #                  -backend-config="region=us-east-1"
    # Do not hard-code the state bucket name here — it must already exist.
  }
}

provider "aws" {
  region = var.aws_region
}
