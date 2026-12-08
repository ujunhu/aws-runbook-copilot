# IAM & Security Runbooks

## Cross-Account AssumeRole AccessDenied — Trust Policy vs Permission Boundary
<!--
id: iam-cross-account-assumerole-denied
service: iam
error_codes: ["AccessDenied", "AccessDeniedException", "is not authorized to assume role"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/IAM/latest/UserGuide/troubleshoot_roles.html
-->

**Symptoms**

An IAM principal in Account A attempts to assume a role in Account B and receives:
```
An error occurred (AccessDenied) when calling the AssumeRole operation:
  User: arn:aws:iam::111111111111:user/deploy-bot is not authorized to assume role:
  arn:aws:iam::222222222222:role/CrossAccountRole
```
Or, a valid assume-role call succeeds but subsequent API calls with the temporary credentials still fail with `AccessDenied`, indicating a Permission Boundary is intersecting.

**Root Cause**

AWS uses a logical AND for cross-account access: both the **trust policy** on the target role (Account B) AND the **identity policy** on the caller (Account A) must allow the action. Additionally, if a **Permission Boundary** is attached to the calling entity, the boundary must also allow `sts:AssumeRole`. Service Control Policies (SCPs) in either account can further restrict the call.

Common failure modes:
1. Trust policy in Account B does not list Account A's ARN under `Principal`.
2. The caller in Account A has no identity policy with `sts:AssumeRole` for the target role ARN.
3. A Permission Boundary on the caller does not include `sts:AssumeRole` or scopes it to a different resource pattern.
4. An SCP in Account A's OU explicitly denies `sts:AssumeRole` to external accounts.

**Diagnostic AWS CLI**

```bash
# 1. Check trust policy on the target role (run from Account B)
aws iam get-role --role-name CrossAccountRole \
  --query "Role.AssumeRolePolicyDocument" --output json

# 2. Simulate the AssumeRole call with IAM Policy Simulator (Account A)
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::111111111111:user/deploy-bot \
  --action-names sts:AssumeRole \
  --resource-arns arn:aws:iam::222222222222:role/CrossAccountRole

# 3. Check Permission Boundary on the calling entity
aws iam get-user --user-name deploy-bot \
  --query "User.PermissionsBoundary"

# 4. Check for SCP denies (requires Organizations read access)
aws organizations list-policies-for-target \
  --target-id <account-id> \
  --filter SERVICE_CONTROL_POLICY \
  --query "Policies[*].{Name:Name,Id:Id}"

# 5. Use CloudTrail to find the exact deny reason
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventName,AttributeValue=AssumeRole \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --query "Events[?contains(CloudTrailEvent, 'AccessDenied')]"
```

**Remediation (Terraform / Config)**

Trust policy in the target role (Account B):
```hcl
data "aws_iam_policy_document" "cross_account_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::111111111111:root"]
    }
    # Optional: restrict to a specific role or user
    condition {
      test     = "ArnLike"
      variable = "aws:PrincipalArn"
      values   = ["arn:aws:iam::111111111111:role/deploy-role"]
    }
    condition {
      test     = "Bool"
      variable = "aws:MultiFactorAuthPresent"
      values   = ["true"]  # Require MFA for sensitive roles
    }
  }
}
```

Identity policy in Account A granting assume-role:
```hcl
resource "aws_iam_role_policy" "allow_cross_account" {
  role = aws_iam_role.deploy_role.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "sts:AssumeRole"
      Resource = "arn:aws:iam::222222222222:role/CrossAccountRole"
    }]
  })
}
```

If a Permission Boundary is blocking, ensure it also allows `sts:AssumeRole`:
```bash
aws iam put-user-permissions-boundary \
  --user-name deploy-bot \
  --permissions-boundary arn:aws:iam::111111111111:policy/PermBoundaryWithSTS
```

---

## KMS Key Policy Blocks — Service Principal Encryption Failures
<!--
id: iam-kms-key-policy-block
service: iam
error_codes: ["AccessDeniedException", "DisabledException", "InvalidKeyUsage", "KMSDisabledException"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-overview.html
-->

**Symptoms**

AWS services or application code fail with KMS-related errors:
```
An error occurred (AccessDeniedException) when calling the GenerateDataKey operation:
  User: arn:aws:sts::123456789012:assumed-role/lambda-exec-role/function-name
  is not authorized to perform: kms:GenerateDataKey on resource: arn:aws:kms:...
```
Or for disabled keys:
```
KMSDisabledException: arn:aws:kms:us-east-1:123456789012:key/abc-123 is disabled
```
S3 SSE-KMS uploads fail, EBS volumes cannot be attached, or RDS cannot start.

**Root Cause**

KMS key access is governed by the **key policy** (resource-based) in combination with IAM policies. Unlike other AWS services, KMS key policies are **not optional** — if the key policy does not explicitly grant access to an IAM principal, that principal cannot use the key even with an IAM policy that allows it.

Common causes:
1. Key policy uses `"Principal": {"AWS": "arn:aws:iam::123456789012:root"}` to delegate to IAM, but the IAM role lacks `kms:GenerateDataKey` / `kms:Decrypt`.
2. Key policy does not include the service principal (e.g., `s3.amazonaws.com`, `rds.amazonaws.com`) in the grants section.
3. Key is disabled or pending deletion.
4. VPC endpoint policy blocks KMS calls from within a VPC.

**Diagnostic AWS CLI**

```bash
# 1. Get the key policy
KEY_ID=alias/my-key
aws kms get-key-policy --key-id $KEY_ID --policy-name default \
  --query Policy --output text | python3 -m json.tool

# 2. Check key metadata (enabled/disabled state)
aws kms describe-key --key-id $KEY_ID \
  --query "KeyMetadata.{State:KeyState,Usage:KeyUsage,Spec:KeySpec}"

# 3. List grants on the key
aws kms list-grants --key-id $KEY_ID

# 4. Test a specific principal's access
aws kms simulate-custom-policy \
  --policy-input-list file://key-policy.json \
  --action-names kms:GenerateDataKey \
  --resource-arns arn:aws:kms:us-east-1:123456789012:key/abc-123

# 5. Check CloudTrail for recent KMS deny events
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventSource,AttributeValue=kms.amazonaws.com \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --query "Events[?contains(CloudTrailEvent,'AccessDenied')].CloudTrailEvent" \
  --output text | python3 -m json.tool
```

**Remediation (Terraform / Config)**

Correct key policy that delegates to IAM and allows service principals:

```hcl
resource "aws_kms_key" "app_key" {
  description             = "Application encryption key"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableIAMUserPermissions"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid    = "AllowLambdaEncryption"
        Effect = "Allow"
        Principal = {
          AWS = aws_iam_role.lambda_exec.arn
        }
        Action   = ["kms:GenerateDataKey", "kms:Decrypt", "kms:DescribeKey"]
        Resource = "*"
      },
      {
        Sid    = "AllowS3ServicePrincipal"
        Effect = "Allow"
        Principal = {
          Service = "s3.amazonaws.com"
        }
        Action   = ["kms:GenerateDataKey", "kms:Decrypt"]
        Resource = "*"
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
        }
      }
    ]
  })
}
```

Re-enable a disabled key:
```bash
aws kms enable-key --key-id arn:aws:kms:us-east-1:123456789012:key/abc-123
```

---

## SCP Explicit Deny Blocking Service Operations in AWS Organizations
<!--
id: iam-scp-explicit-deny
service: iam
error_codes: ["AccessDenied", "An error occurred (AccessDenied) when calling"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps_troubleshooting.html
-->

**Symptoms**

An IAM principal with a seemingly complete IAM policy still receives `AccessDenied`. The error appears for actions the role explicitly has in its policy:
```
An error occurred (AccessDenied) when calling the CreateBucket operation:
  User: arn:aws:sts::123456789012:assumed-role/DevRole/session
  is not authorized to perform: s3:CreateBucket with an explicit deny in a service control policy
```
The phrase **"explicit deny in a service control policy"** in the error message is the definitive indicator. Without that phrase, it may still be an SCP deny but reported as a generic `AccessDenied`.

**Root Cause**

SCPs act as guardrails on the maximum permissions available in an AWS account within an Organization. An SCP `Deny` on an OU or account cannot be overridden by any IAM policy in that account — even by the root user. SCPs are evaluated before IAM policies; an explicit `Deny` in any applicable SCP terminates evaluation immediately.

Common scenarios:
1. A security team SCP denies certain regions or services globally: `Deny` on `*` for regions outside `us-east-1`.
2. Data residency SCPs deny S3 operations outside approved regions.
3. A "preventive control" SCP blocks disabling of CloudTrail, GuardDuty, or Config.
4. Catch-all `Deny *` SCP with exceptions that do not include the service being called.

**Diagnostic AWS CLI**

```bash
# 1. Identify which SCPs apply to the account
ACCOUNT_ID=123456789012
# Find the OU path
aws organizations list-parents --child-id $ACCOUNT_ID

# 2. List SCPs on a given OU
OU_ID=ou-xxxx-yyyyyyyy
aws organizations list-policies-for-target \
  --target-id $OU_ID \
  --filter SERVICE_CONTROL_POLICY \
  --query "Policies[*].{Name:Name,Id:Id,AwsManaged:AwsManaged}"

# 3. Get the full SCP document
SCP_ID=p-xxxxxxxxxx
aws organizations describe-policy --policy-id $SCP_ID \
  --query "Policy.Content" --output text | python3 -m json.tool

# 4. Check effective policies for an account
aws organizations describe-effective-policy \
  --policy-type SERVICE_CONTROL_POLICY \
  --target-id $ACCOUNT_ID

# 5. Access Analyzer to identify blocking policy
aws accessanalyzer validate-policy \
  --policy-document file://my-policy.json \
  --policy-type IDENTITY_POLICY
```

**Remediation (Terraform / Config)**

If you manage the SCP, add an exception for specific roles or add the needed action:
```hcl
resource "aws_organizations_policy" "deny_non_approved_regions" {
  name        = "DenyNonApprovedRegions"
  description = "Restrict to us-east-1 and us-west-2 only"
  type        = "SERVICE_CONTROL_POLICY"

  content = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid    = "DenyAllOutsideApprovedRegions"
      Effect = "Deny"
      NotAction = [
        "iam:*", "organizations:*", "support:*",
        "sts:*", "cloudfront:*", "route53:*", "waf:*"
      ]
      Resource = "*"
      Condition = {
        StringNotEquals = {
          "aws:RequestedRegion" = ["us-east-1", "us-west-2"]
        }
        ArnNotLike = {
          "aws:PrincipalARN" = [
            "arn:aws:iam::*:role/BreakGlassRole",
            "arn:aws:iam::*:role/InfraAdmin"
          ]
        }
      }
    }]
  })
}
```

If you do not own the SCP, escalate to the Cloud Platform team and request either an exception for the specific role ARN or an update to the SCP statement. Document the business justification — SCP changes affect the entire OU.

---

## OIDC Federation Trust Errors — GitHub Actions / Kubernetes Service Account
<!--
id: iam-oidc-federation-errors
service: iam
error_codes: ["AccessDenied", "WebIdentityErr", "InvalidIdentityToken", "STSError"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_oidc.html
-->

**Symptoms**

GitHub Actions workflows fail when assuming an AWS IAM role via OIDC:
```
Error: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
```
Or Python/JS SDK raises:
```
botocore.exceptions.ClientError: An error occurred (InvalidIdentityToken):
  No OpenIDConnect provider found in your account for https://token.actions.githubusercontent.com
```
Kubernetes pods with projected service account tokens get:
```
WebIdentityErr: failed to retrieve credentials
STSError: InvalidIdentityToken: Couldn't retrieve verification key from your identity provider
```

**Root Cause**

1. **GitHub Actions**: The OIDC provider `https://token.actions.githubusercontent.com` is not registered in the AWS account, or the trust policy condition does not match the workflow's `sub` claim (e.g., `repo:org/repo:ref:refs/heads/main`).
2. **EKS / Kubernetes**: The projected token's issuer does not match the registered OIDC provider URL (e.g., trailing slash difference, HTTP vs HTTPS).
3. **Audience mismatch**: GitHub Actions tokens use `sts.amazonaws.com` as the audience; a trust policy checking for a different audience will reject them.
4. **Clock skew**: Tokens are JWT-signed with an `iat` claim. If the system clock is significantly skewed, STS may reject the token as future-dated or expired.

**Diagnostic AWS CLI**

```bash
# 1. Verify GitHub Actions OIDC provider is registered
aws iam list-open-id-connect-providers \
  | grep token.actions.githubusercontent.com

# 2. Check trust policy conditions for the role
aws iam get-role --role-name GitHubActionsDeployRole \
  --query "Role.AssumeRolePolicyDocument" --output json

# 3. Decode a GitHub Actions OIDC token (from $ACTIONS_ID_TOKEN_REQUEST_URL)
# In workflow: echo $GITHUB_TOKEN | cut -d. -f2 | base64 -d | python3 -m json.tool
# Look for: sub, aud, iss, repository, ref fields

# 4. Create the OIDC provider for GitHub Actions if missing
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1

# 5. Test from workflow using aws-actions/configure-aws-credentials
# In workflow YAML:
# - uses: aws-actions/configure-aws-credentials@v4
#   with:
#     role-to-assume: arn:aws:iam::123456789012:role/GitHubActionsDeployRole
#     aws-region: us-east-1
```

**Remediation (Terraform / Config)**

```hcl
resource "aws_iam_openid_connect_provider" "github_actions" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

data "aws_iam_policy_document" "github_actions_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github_actions.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      # Allow any branch of the specific repo; tighten to specific branch for prod
      values   = ["repo:my-org/my-repo:*"]
    }
  }
}

resource "aws_iam_role" "github_actions_deploy" {
  name               = "GitHubActionsDeployRole"
  assume_role_policy = data.aws_iam_policy_document.github_actions_trust.json
  max_session_duration = 3600
}
```

For tighter security, pin the `sub` condition to a specific branch:
```hcl
values = ["repo:my-org/my-repo:ref:refs/heads/main"]
```

Rotate the thumbprint annually or when GitHub rotates their signing certificate. Subscribe to `https://github.blog/changelog/` for certificate rotation announcements.
