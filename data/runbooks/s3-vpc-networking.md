# S3 & VPC Networking Runbooks

## S3 AccessDenied — Bucket Policy vs Block Public Access Conflict
<!--
id: s3-access-denied-bucket-policy
service: s3-vpc
error_codes: ["AccessDenied", "403 Forbidden", "Access Denied", "AllAccessDisabled"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/AmazonS3/latest/userguide/troubleshoot-403-errors.html
-->

**Symptoms**

S3 object requests return HTTP 403:
```
An error occurred (AccessDenied) when calling the GetObject operation: Access Denied
```
Or when attempting to set a bucket policy:
```
An error occurred (AccessDenied) when calling the PutBucketPolicy operation:
  User: arn:aws:iam::123456789012:user/admin is not authorized to perform: s3:PutBucketPolicy
```
Or public access returns:
```xml
<Error>
  <Code>AllAccessDisabled</Code>
  <Message>All access to this object has been disabled</Message>
</Error>
```
Errors persist even when the bucket policy explicitly grants access to the principal.

**Root Cause**

S3 access control uses layered evaluation with multiple veto points:

1. **Block Public Access (BPA) overrides bucket policies**: If BPA is enabled at the account or bucket level with `BlockPublicPolicy: true`, any bucket policy granting public access is blocked — even if the policy itself is valid.
2. **Object ownership and ACLs**: If `ObjectOwnership` is set to `BucketOwnerEnforced`, ACLs are disabled. If set otherwise, objects uploaded by other accounts may have ACLs granting access to the uploader only, overriding bucket policy.
3. **Missing s3:GetObject in bucket policy**: The bucket policy allows `s3:ListBucket` but not `s3:GetObject` — common copy-paste error.
4. **Resource ARN mismatch in bucket policy**: Policy uses `arn:aws:s3:::my-bucket` (the bucket itself) for object-level actions instead of `arn:aws:s3:::my-bucket/*`.
5. **VPC endpoint S3 policy conflict**: A VPC endpoint policy denies access, and traffic from within the VPC is routed through it.

**Diagnostic AWS CLI**

```bash
# 1. Check Block Public Access settings at account level
aws s3control get-public-access-block \
  --account-id 123456789012

# 2. Check Block Public Access at bucket level
BUCKET=my-bucket
aws s3api get-public-access-block --bucket $BUCKET

# 3. Get the bucket policy
aws s3api get-bucket-policy --bucket $BUCKET \
  --query Policy --output text | python3 -m json.tool

# 4. Check object ACL and ownership
aws s3api get-object-acl \
  --bucket $BUCKET \
  --key path/to/object.txt

# 5. Check bucket ACL
aws s3api get-bucket-acl --bucket $BUCKET

# 6. Use S3 Access Analyzer to identify the deny reason
aws accessanalyzer list-access-previews \
  --analyzer-arn arn:aws:access-analyzer:us-east-1:123456789012:analyzer/my-analyzer

# 7. Test effective permissions using IAM Policy Simulator
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::123456789012:role/app-role \
  --action-names s3:GetObject \
  --resource-arns arn:aws:s3:::my-bucket/path/to/object.txt \
  --context-entries '[{"ContextKeyName":"s3:prefix","ContextKeyValues":["path/to/"],"ContextKeyType":"string"}]'
```

**Remediation (Terraform / Config)**

Correctly configure bucket policy, BPA, and object ownership:

```hcl
resource "aws_s3_bucket" "app_data" {
  bucket = "my-app-data-bucket"
}

# Disable public access — keep enabled for private buckets
resource "aws_s3_bucket_public_access_block" "app_data" {
  bucket = aws_s3_bucket.app_data.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Enforce bucket owner for all objects (disables ACLs)
resource "aws_s3_bucket_ownership_controls" "app_data" {
  bucket = aws_s3_bucket.app_data.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_policy" "app_data" {
  bucket = aws_s3_bucket.app_data.id
  # Must apply after public access block, otherwise policy may be rejected
  depends_on = [aws_s3_bucket_public_access_block.app_data]

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "AllowAppRoleAccess"
        Effect = "Allow"
        Principal = { AWS = aws_iam_role.app_role.arn }
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        # Correct: use /* for object actions
        Resource = "${aws_s3_bucket.app_data.arn}/*"
      },
      {
        Sid    = "AllowListBucket"
        Effect = "Allow"
        Principal = { AWS = aws_iam_role.app_role.arn }
        Action   = "s3:ListBucket"
        # Correct: use bucket ARN (no /*) for ListBucket
        Resource = aws_s3_bucket.app_data.arn
      },
      {
        Sid    = "DenyInsecureTransport"
        Effect = "Deny"
        Principal = "*"
        Action   = "s3:*"
        Resource = [
          aws_s3_bucket.app_data.arn,
          "${aws_s3_bucket.app_data.arn}/*"
        ]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })
}
```

---

## S3 VPC Gateway Endpoint Routing Failures — Route Table and Policy Misconfiguration
<!--
id: s3-vpc-gateway-endpoint-routing
service: s3-vpc
error_codes: ["RequestError", "connect: connection refused", "dial tcp"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/vpc/latest/userguide/vpc-endpoints-s3.html
-->

**Symptoms**

EC2 instances or Lambda functions within a VPC cannot reach S3 despite a VPC Gateway Endpoint being configured:
```
RequestError: send request failed caused by: Post "https://s3.amazonaws.com/...":
  dial tcp: lookup s3.amazonaws.com: i/o timeout
```
Or AWS CLI from within the VPC:
```
$ aws s3 ls s3://my-bucket
(hangs for 30+ seconds then times out)
```
Adding `--no-sign-request` or changing to a different region endpoint resolves the issue, suggesting the endpoint policy may be blocking.

**Root Cause**

S3 VPC Gateway Endpoints route traffic within AWS without traversing the internet, but require correct configuration at three layers:

1. **Route table missing endpoint route**: The subnet's route table must have a route entry for the S3 prefix list (`pl-xxxxxxxxx`) pointing to the gateway endpoint (`vpce-xxxxxxxx`). Without this, traffic to S3 public IPs exits via the NAT Gateway or is dropped if no NAT exists.
2. **Endpoint policy too restrictive**: The VPC endpoint policy may deny the calling principal or restrict to a specific bucket, while the application accesses a different bucket.
3. **Private DNS resolution mismatch**: S3 gateway endpoints do NOT support private DNS names — DNS resolves to S3 public IPs, but routing is handled via prefix lists. If a Network Firewall or custom DNS overrides resolution to private IPs, gateway endpoint routing breaks.
4. **Security group egress rules**: Although gateway endpoints don't use security groups directly, instance security groups blocking HTTPS (443) outbound to the prefix list prevent connection.

**Diagnostic AWS CLI**

```bash
# 1. Check if VPC endpoint exists and its state
VPC_ID=vpc-0abc123
aws ec2 describe-vpc-endpoints \
  --filters "Name=vpc-id,Values=$VPC_ID" "Name=service-name,Values=com.amazonaws.us-east-1.s3" \
  --query "VpcEndpoints[*].{Id:VpcEndpointId,State:State,Type:VpcEndpointType,Policy:PolicyDocument}"

# 2. Check route tables for S3 prefix list entry
ENDPOINT_ID=vpce-0abc123
aws ec2 describe-route-tables \
  --filters "Name=vpc-id,Values=$VPC_ID" \
  --query "RouteTables[*].{Id:RouteTableId,Routes:Routes[?GatewayId=='$ENDPOINT_ID']}"

# 3. Get the S3 managed prefix list ID for the region
aws ec2 describe-prefix-lists \
  --filters "Name=prefix-list-name,Values=com.amazonaws.us-east-1.s3" \
  --query "PrefixLists[*].{Id:PrefixListId,CIDRs:Cidrs}"

# 4. Check endpoint policy
aws ec2 describe-vpc-endpoints \
  --vpc-endpoint-ids $ENDPOINT_ID \
  --query "VpcEndpoints[0].PolicyDocument" --output text | python3 -m json.tool

# 5. Test from within the VPC (run on EC2 or via SSM)
aws ssm start-session --target i-0abc123
# In the session:
# curl -v https://s3.amazonaws.com/  (should NOT go through public internet)
# traceroute -T -p 443 s3.amazonaws.com  (should not show NAT gateway hops)
```

**Remediation (Terraform / Config)**

```hcl
# Data source to get S3 prefix list ID dynamically
data "aws_prefix_list" "s3" {
  name = "com.amazonaws.${var.aws_region}.s3"
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.aws_region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = concat(
    aws_route_table.private[*].id,
    [aws_route_table.public.id]
  )

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = "*"
      Action    = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject",
                   "s3:ListBucket", "s3:GetBucketLocation"]
      Resource  = [
        "arn:aws:s3:::*",    # Allow all buckets in this account
        "arn:aws:s3:::*/*"
      ]
    }]
  })

  tags = { Name = "s3-gateway-endpoint" }
}

# Ensure private route tables have the prefix list route
# (Gateway endpoints automatically add routes, but this makes it explicit in Terraform state)
resource "aws_route" "private_s3" {
  count                  = length(aws_route_table.private)
  route_table_id         = aws_route_table.private[count.index].id
  destination_prefix_list_id = data.aws_prefix_list.s3.id
  vpc_endpoint_id        = aws_vpc_endpoint.s3.id
}

# Security group egress for S3 (using prefix list)
resource "aws_security_group_rule" "egress_s3" {
  type              = "egress"
  security_group_id = aws_security_group.app.id
  from_port         = 443
  to_port           = 443
  protocol          = "tcp"
  prefix_list_ids   = [data.aws_prefix_list.s3.id]
  description       = "HTTPS to S3 via VPC Gateway Endpoint"
}
```

---

## NAT Gateway Cross-AZ Data Transfer Cost Spikes — S3 Traffic Optimization
<!--
id: s3-nat-gateway-cross-az-cost
service: s3-vpc
error_codes: []
doc_type: cost-optimization
severity: medium
reference_url: https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html
-->

**Symptoms**

AWS Cost Explorer shows unexpectedly high data transfer charges under the EC2 or VPC line item. Specifically, `EC2-Other: NatGateway-Bytes` cost is high despite S3 traffic appearing to stay within the VPC. Cross-AZ data transfer charges appear on the bill under `DataTransfer-Regional-Bytes`. Disabling NAT Gateway (temporarily) causes all S3 traffic to fail, confirming S3 traffic is routed through it.

**Root Cause**

S3 is a regional (not AZ-local) service. When an EC2 instance in `us-east-1a` reads from S3 through a NAT Gateway deployed in `us-east-1b`, two cost components apply:

1. **NAT Gateway data processing**: $0.045/GB for all data passing through the NAT Gateway.
2. **Cross-AZ data transfer**: $0.01/GB for traffic crossing AZ boundaries to reach the NAT Gateway.

This occurs when:
1. **No S3 VPC Gateway Endpoint**: All S3 traffic exits through the NAT Gateway unnecessarily. S3 Gateway Endpoints are free.
2. **NAT Gateway in different AZ than workload**: EC2 instances in AZ-a are routing through a NAT Gateway in AZ-b, paying cross-AZ transfer on every byte.
3. **S3 Transfer Acceleration or PrivateLink enabled unnecessarily**: S3 Transfer Acceleration adds $0.04–0.08/GB on top; S3 Interface Endpoints cost $0.01/GB processed vs free Gateway Endpoints.

**Diagnostic AWS CLI**

```bash
# 1. Identify S3 traffic through NAT Gateway using VPC Flow Logs
aws logs start-query \
  --log-group-name /vpc/flow-logs \
  --start-time $(($(date +%s) - 86400)) \
  --end-time $(date +%s) \
  --query-string '
    fields @timestamp, srcAddr, dstAddr, bytes, action
    | filter dstAddr like /52\./ or dstAddr like /54\./
    | stats sum(bytes) as totalBytes by srcAddr
    | sort totalBytes desc
    | limit 20'

# 2. Check if S3 Gateway Endpoint is in place
aws ec2 describe-vpc-endpoints \
  --filters "Name=service-name,Values=com.amazonaws.us-east-1.s3" \
           "Name=vpc-endpoint-type,Values=Gateway"

# 3. Check NAT Gateway metrics for bytes processed
NAT_ID=nat-0abc123
aws cloudwatch get-metric-statistics \
  --namespace AWS/NatGateway \
  --metric-name BytesOutToDestination \
  --dimensions Name=NatGatewayId,Value=$NAT_ID \
  --start-time $(date -u -v-24H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 3600 --statistics Sum

# 4. Verify S3 bucket region matches workload region
aws s3api get-bucket-location --bucket my-bucket

# 5. Check for S3 Transfer Acceleration (adds cost)
aws s3api get-bucket-accelerate-configuration --bucket my-bucket

# 6. Use Cost Explorer to drill into NAT Gateway charges
aws ce get-cost-and-usage \
  --time-period Start=$(date -u -v-30d +%Y-%m-%d),End=$(date -u +%Y-%m-%d) \
  --granularity MONTHLY \
  --filter '{"Dimensions":{"Key":"USAGE_TYPE","Values":["NatGateway-Bytes"]}}' \
  --metrics "UnblendedCost" "UsageQuantity" \
  --group-by Type=DIMENSION,Key=REGION
```

**Remediation (Terraform / Config)**

The most impactful fix is adding an S3 Gateway Endpoint (zero cost) which eliminates NAT Gateway processing charges for S3:

```hcl
# S3 Gateway Endpoint — free, eliminates NAT Gateway S3 traffic charges
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.aws_region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = aws_route_table.private[*].id
  tags              = { Name = "s3-gateway-free-endpoint" }
}

# Deploy one NAT Gateway per AZ to eliminate cross-AZ transfer for non-S3 traffic
resource "aws_eip" "nat" {
  count  = length(var.availability_zones)
  domain = "vpc"
}

resource "aws_nat_gateway" "main" {
  count         = length(var.availability_zones)
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id
  tags          = { Name = "nat-${var.availability_zones[count.index]}" }
}

# Route each private subnet to its AZ-local NAT Gateway
resource "aws_route_table" "private" {
  count  = length(var.availability_zones)
  vpc_id = aws_vpc.main.id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[count.index].id
  }

  # S3 route via free gateway endpoint (automatically added by endpoint resource)
  tags = { Name = "private-rt-${var.availability_zones[count.index]}" }
}

# Associate each private subnet with its AZ-local route table
resource "aws_route_table_association" "private" {
  count          = length(var.availability_zones)
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[count.index].id
}
```

Expected savings after adding the S3 Gateway Endpoint: 100% of NAT Gateway data processing charges for S3 traffic, plus 100% of cross-AZ transfer charges for S3. Typical savings for data-intensive applications: $200–$2,000+/month.

Disable S3 Transfer Acceleration if not needed for global uploads:
```bash
aws s3api put-bucket-accelerate-configuration \
  --bucket my-bucket \
  --accelerate-configuration Status=Suspended
```

---

## Cross-Account S3 Access Failing Despite Bucket Policy Allowing Role
<!--
id: s3-cross-account-role-access
service: s3-vpc
error_codes: ["AccessDenied", "403", "is not authorized to perform: s3:GetObject"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/AmazonS3/latest/userguide/example-bucket-policies.html
-->

**Symptoms**

An IAM role in Account B (consumer account) attempts to access an S3 bucket in Account A (data account) and receives:
```
An error occurred (AccessDenied) when calling the GetObject operation:
  User: arn:aws:sts::222222222222:assumed-role/DataConsumerRole/session
  is not authorized to perform: s3:GetObject on resource: "arn:aws:s3:::data-account-bucket/file.csv"
  because no resource-based policy allows the s3:GetObject action
```
The bucket policy in Account A explicitly lists Account B's role ARN with `Allow`. However, access still fails. The role in Account B has `s3:GetObject` in its IAM policy.

**Root Cause**

Cross-account S3 access requires BOTH of the following to be true:

1. **Bucket policy in Account A** must explicitly grant the cross-account principal `Allow` for the requested action.
2. **IAM policy in Account B** on the calling role must also grant the action.

This is different from same-account access, where the bucket policy alone can grant access. The error message "no resource-based policy allows the action" is misleading — it fires when S3 evaluates Account B credentials against Account A's bucket policy and the bucket policy alone would not be sufficient (or the ARN in the bucket policy does not match the caller's ARN).

Additional causes:
1. **Bucket policy uses account ID rather than role ARN**: `Principal: {"AWS": "arn:aws:iam::222222222222:root"}` grants to any principal in Account B, but the calling role's IAM policy still needs to allow the action.
2. **Object ownership set to `BucketOwnerPreferred` or `ObjectWriter`**: Objects uploaded from Account B are owned by Account B's user. Account A's bucket policy cannot grant access to objects it doesn't own.
3. **KMS encryption**: The object is encrypted with Account A's KMS key; Account B's role lacks `kms:Decrypt` permission on that key.
4. **SCP in Account B denies cross-account S3 access**: An Organization SCP blocks outbound data access.

**Diagnostic AWS CLI**

```bash
# 1. Verify the bucket policy principal exactly matches the caller's ARN
# (run from Account A)
BUCKET=data-account-bucket
aws s3api get-bucket-policy --bucket $BUCKET \
  --query Policy --output text | python3 -m json.tool | grep -A5 "Principal"

# 2. Check the calling role's IAM policies (run from Account B)
ROLE_NAME=DataConsumerRole
aws iam list-role-policies --role-name $ROLE_NAME
aws iam list-attached-role-policies --role-name $ROLE_NAME

# 3. Simulate the cross-account access from Account B's perspective
aws iam simulate-principal-policy \
  --policy-source-arn arn:aws:iam::222222222222:role/DataConsumerRole \
  --action-names s3:GetObject \
  --resource-arns arn:aws:s3:::data-account-bucket/file.csv

# 4. Check object ownership and encryption
aws s3api head-object \
  --bucket $BUCKET \
  --key file.csv \
  --query "{Owner:@.owner,Encryption:ServerSideEncryption,KMSKeyId:SSEKMSKeyId}"

# 5. Check bucket object ownership setting
aws s3api get-bucket-ownership-controls --bucket $BUCKET

# 6. Verify from Account B using assumed role credentials
TEMP_CREDS=$(aws sts assume-role \
  --role-arn arn:aws:iam::222222222222:role/DataConsumerRole \
  --role-session-name debug-session \
  --query "Credentials.[AccessKeyId,SecretAccessKey,SessionToken]" \
  --output text)
AWS_ACCESS_KEY_ID=$(echo $TEMP_CREDS | awk '{print $1}') \
AWS_SECRET_ACCESS_KEY=$(echo $TEMP_CREDS | awk '{print $2}') \
AWS_SESSION_TOKEN=$(echo $TEMP_CREDS | awk '{print $3}') \
aws s3api get-object --bucket $BUCKET --key file.csv /tmp/test.csv
```

**Remediation (Terraform / Config)**

Bucket policy in Account A with correct cross-account grants:

```hcl
# Account A — bucket owner account (data account)
resource "aws_s3_bucket_policy" "cross_account_data" {
  bucket = aws_s3_bucket.data.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "CrossAccountReadAccess"
        Effect = "Allow"
        Principal = {
          AWS = [
            # Use specific role ARN, not account root, for least privilege
            "arn:aws:iam::222222222222:role/DataConsumerRole"
          ]
        }
        Action   = ["s3:GetObject", "s3:GetObjectVersion"]
        Resource = "${aws_s3_bucket.data.arn}/*"
      },
      {
        Sid    = "CrossAccountListAccess"
        Effect = "Allow"
        Principal = {
          AWS = "arn:aws:iam::222222222222:role/DataConsumerRole"
        }
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.data.arn
        Condition = {
          StringLike = {
            "s3:prefix" = ["data/*"]  # Restrict to specific prefix
          }
        }
      }
    ]
  })
}

# If objects are KMS-encrypted, also update the KMS key policy in Account A
resource "aws_kms_key" "data_key" {
  description = "Data bucket encryption key"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableAccountAAdmin"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::111111111111:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid    = "AllowCrossAccountDecrypt"
        Effect = "Allow"
        Principal = {
          AWS = "arn:aws:iam::222222222222:role/DataConsumerRole"
        }
        Action   = ["kms:Decrypt", "kms:DescribeKey"]
        Resource = "*"
      }
    ]
  })
}
```

IAM policy in Account B on the consuming role:
```hcl
# Account B — consumer account
resource "aws_iam_role_policy" "cross_account_s3" {
  role = aws_iam_role.data_consumer.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ReadCrossAccountS3"
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:GetObjectVersion", "s3:ListBucket"]
        Resource = [
          "arn:aws:s3:::data-account-bucket",
          "arn:aws:s3:::data-account-bucket/*"
        ]
      },
      {
        Sid    = "DecryptCrossAccountKMS"
        Effect = "Allow"
        Action = ["kms:Decrypt", "kms:DescribeKey"]
        # Must reference Account A's KMS key ARN
        Resource = "arn:aws:kms:us-east-1:111111111111:key/abc-123-key-id"
      }
    ]
  })
}
```

For objects uploaded by Account B that become inaccessible to Account A, enforce bucket owner as object owner:
```bash
aws s3api put-bucket-ownership-controls \
  --bucket data-account-bucket \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
```

After enabling `BucketOwnerEnforced`, re-upload objects from Account B so Account A automatically becomes the owner, enabling full policy-based access control.

---

## NAT Gateway Outbound Internet Unreachable — Private Subnet Routing Misconfiguration
<!--
id: s3-vpc-nat-gateway-internet-unreachable
service: s3-vpc
error_codes: ["connect: connection timed out", "dial tcp: i/o timeout", "No route to host", "Network is unreachable"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html
-->

**Symptoms**

EC2 instances, ECS tasks, or Lambda functions in a private subnet cannot reach the internet despite a NAT Gateway being provisioned:
```
curl: (28) Failed to connect to example.com port 443 after 30000 ms: Connection timed out
```
Or from a containerized workload or Lambda VPC:
```
dial tcp: lookup api.example.com on 169.254.169.253:53: read udp: i/o timeout
connect: connection timed out
```
Outbound connections time out silently. Inbound traffic through an ALB or API Gateway continues to work, isolating the problem to egress. Adding a public IP directly to the instance resolves the issue, confirming the NAT Gateway path is broken.

**Root Cause**

Outbound internet access from a private subnet requires a correctly chained path: **Private Subnet → Private Route Table (0.0.0.0/0 → nat-\*) → NAT Gateway (in public subnet) → Public Route Table (0.0.0.0/0 → igw-\*) → Internet Gateway**. Any break in this chain silently drops traffic. The four most common failure modes are:

1. **NAT Gateway placed in a private subnet**: A NAT Gateway must reside in a **public subnet** (a subnet with a route table entry `0.0.0.0/0 → igw-*`) with an Elastic IP. Placing it in a private subnet means the NAT Gateway has no path to the internet and cannot forward traffic — the AWS Console allows this but the gateway becomes non-functional for internet egress.

2. **Public subnet route table missing IGW route**: Even if the NAT Gateway is in a correctly labeled "public" subnet, if that subnet's route table lacks `0.0.0.0/0 → igw-*`, outbound traffic from the NAT Gateway is dropped. The Internet Gateway must be attached to the VPC and explicitly listed in the public subnet's route table.

3. **Private subnet route table missing NAT route**: The private subnet's route table must contain a default route `0.0.0.0/0 → nat-<id>`. Without this route, traffic with no more-specific match is dropped. This is the most common misconfiguration after creating a NAT Gateway without updating existing private route tables.

4. **Stateless NACL blocking ephemeral return ports**: Network ACLs evaluate each direction independently. Outbound traffic from the instance leaves on port 443, but the **return traffic** arrives on ephemeral ports (1024–65535). If NACL inbound rules on the private subnet (or the public subnet hosting the NAT Gateway) do not allow inbound TCP on ports 1024–65535, return packets are silently dropped and all connections appear to time out.

**Diagnostic AWS CLI**

```bash
# 1. Check NAT Gateway state and confirm it is in the correct subnet
VPC_ID=vpc-0abc123
aws ec2 describe-nat-gateways \
  --filter "Name=vpc-id,Values=$VPC_ID" \
  --query "NatGateways[*].{Id:NatGatewayId,State:State,Subnet:SubnetId,EIP:NatGatewayAddresses[0].PublicIp}"

# 2. Verify the NAT Gateway's subnet has an IGW route (confirms it is public)
NAT_SUBNET=subnet-0abc123
aws ec2 describe-route-tables \
  --filters "Name=association.subnet-id,Values=$NAT_SUBNET" \
  --query "RouteTables[*].Routes[?starts_with(GatewayId,'igw-')]"

# 3. Check private subnet route table for NAT Gateway default route
PRIVATE_SUBNET=subnet-0def456
aws ec2 describe-route-tables \
  --filters "Name=association.subnet-id,Values=$PRIVATE_SUBNET" \
  --query "RouteTables[*].{Id:RouteTableId,Routes:Routes}"

# 4. Confirm Internet Gateway is attached to the VPC
aws ec2 describe-internet-gateways \
  --filters "Name=attachment.vpc-id,Values=$VPC_ID" \
  --query "InternetGateways[*].{Id:InternetGatewayId,State:Attachments[0].State}"

# 5. Check NACL rules on the private subnet for ephemeral inbound allowance
aws ec2 describe-network-acls \
  --filters "Name=association.subnet-id,Values=$PRIVATE_SUBNET" \
  --query "NetworkAcls[*].{Id:NetworkAclId,Inbound:Entries[?Egress==\`false\`],Outbound:Entries[?Egress==\`true\`]}"

# 6. Check NACL rules on the public subnet (NAT Gateway host)
aws ec2 describe-network-acls \
  --filters "Name=association.subnet-id,Values=$NAT_SUBNET" \
  --query "NetworkAcls[*].{Id:NetworkAclId,Inbound:Entries[?Egress==\`false\`],Outbound:Entries[?Egress==\`true\`]}"

# 7. Verify NAT Gateway Elastic IP allocation
NAT_ID=nat-0abc123
aws ec2 describe-nat-gateways \
  --nat-gateway-ids $NAT_ID \
  --query "NatGateways[0].NatGatewayAddresses"

# 8. Check subnets to identify public vs private by route table
aws ec2 describe-subnets \
  --filters "Name=vpc-id,Values=$VPC_ID" \
  --query "Subnets[*].{Id:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,MapPublicIp:MapPublicIpOnLaunch}"
```

**Remediation (Terraform / Config)**

Correct placement of the NAT Gateway in a public subnet with proper routing and NACL rules:

```hcl
# 1. Internet Gateway for the VPC
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "main-igw" }
}

# 2. Elastic IP for NAT Gateway (required)
resource "aws_eip" "nat" {
  domain     = "vpc"
  depends_on = [aws_internet_gateway.main]
  tags       = { Name = "nat-eip" }
}

# 3. NAT Gateway must be in a PUBLIC subnet (not private)
resource "aws_nat_gateway" "main" {
  allocation_id = aws_eip.nat.id
  subnet_id     = aws_subnet.public.id  # Must reference a public subnet
  depends_on    = [aws_internet_gateway.main]
  tags          = { Name = "nat-gateway" }
}

# 4. Public subnet route table with IGW default route
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "public-rt" }
}

resource "aws_route" "public_igw" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main.id
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# 5. Private subnet route table with NAT Gateway default route
resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "private-rt" }
}

resource "aws_route" "private_nat" {
  route_table_id         = aws_route_table.private.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.main.id
}

resource "aws_route_table_association" "private" {
  subnet_id      = aws_subnet.private.id
  route_table_id = aws_route_table.private.id
}

# 6. NACL rules — allow ephemeral return traffic (stateless, both directions required)
resource "aws_network_acl_rule" "private_inbound_ephemeral" {
  network_acl_id = aws_network_acl.private.id
  rule_number    = 100
  protocol       = "tcp"
  rule_action    = "allow"
  egress         = false
  cidr_block     = "0.0.0.0/0"
  from_port      = 1024
  to_port        = 65535
}

resource "aws_network_acl_rule" "private_outbound_https" {
  network_acl_id = aws_network_acl.private.id
  rule_number    = 110
  protocol       = "tcp"
  rule_action    = "allow"
  egress         = true
  cidr_block     = "0.0.0.0/0"
  from_port      = 443
  to_port        = 443
}

resource "aws_network_acl_rule" "public_inbound_ephemeral" {
  network_acl_id = aws_network_acl.public.id
  rule_number    = 100
  protocol       = "tcp"
  rule_action    = "allow"
  egress         = false
  cidr_block     = "0.0.0.0/0"
  from_port      = 1024
  to_port        = 65535
}

resource "aws_network_acl_rule" "public_outbound_https" {
  network_acl_id = aws_network_acl.public.id
  rule_number    = 110
  protocol       = "tcp"
  rule_action    = "allow"
  egress         = true
  cidr_block     = "0.0.0.0/0"
  from_port      = 443
  to_port        = 443
}
```
