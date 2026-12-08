# EKS & EMR on EKS Runbooks

## EKS Pod CrashLoopBackOff with IRSA AccessDeniedException on S3
<!--
id: eks-crashloop-irsa-s3
service: eks-emr
error_codes: ["CrashLoopBackOff", "AccessDeniedException", "InvalidIdentityToken"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html
-->

**Symptoms**

Pod restarts continually with status `CrashLoopBackOff`. Logs contain:
```
An error occurred (AccessDeniedException) when calling the GetObject operation:
  User: arn:aws:sts::123456789012:assumed-role/my-pod-role/... is not authorized to perform: s3:GetObject
```
Or the OIDC token exchange itself fails:
```
InvalidIdentityToken: Couldn't retrieve verification key from your identity provider
```
The pod's `serviceAccountName` is set, yet the AWS SDK inside the container receives no credentials or stale credentials that are rejected by STS.

**Root Cause**

IRSA works by injecting a projected OIDC token into the pod via a `ServiceAccount` annotation (`eks.amazonaws.com/role-arn`). Three failure modes are common:

1. **OIDC provider not registered**: The cluster's OIDC issuer URL is not added as an Identity Provider in IAM.
2. **Trust policy audience/subject mismatch**: The IAM role's trust policy `StringEquals` condition does not exactly match `system:serviceaccount:<namespace>:<sa-name>`.
3. **Stale token or token volume missing**: The mutating webhook (`eks-pod-identity-webhook`) was not running when the pod was scheduled, so the `AWS_WEB_IDENTITY_TOKEN_FILE` env var was never injected.

**Diagnostic AWS CLI**

```bash
# 1. Verify the OIDC provider is registered for the cluster
CLUSTER=my-cluster
REGION=us-east-1
OIDC_URL=$(aws eks describe-cluster --name $CLUSTER --region $REGION \
  --query "cluster.identity.oidc.issuer" --output text | sed 's|https://||')

aws iam list-open-id-connect-providers \
  | grep $OIDC_URL

# 2. Check the trust policy of the IAM role
aws iam get-role --role-name my-pod-role \
  --query "Role.AssumeRolePolicyDocument" --output json

# 3. Inspect running pod for injected env vars
kubectl describe pod <pod-name> -n <namespace> | grep -A5 "AWS_"

# 4. Check webhook is running
kubectl get pods -n kube-system | grep pod-identity-webhook

# 5. Manually test STS token exchange
TOKEN=$(kubectl exec -it <pod> -- cat $AWS_WEB_IDENTITY_TOKEN_FILE)
aws sts assume-role-with-web-identity \
  --role-arn arn:aws:iam::123456789012:role/my-pod-role \
  --role-session-name debug \
  --web-identity-token "$TOKEN"
```

**Remediation (Terraform / Config)**

Register the OIDC provider and fix the trust policy:

```hcl
data "tls_certificate" "eks" {
  url = aws_eks_cluster.main.identity[0].oidc[0].issuer
}

resource "aws_iam_openid_connect_provider" "eks" {
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = [data.tls_certificate.eks.certificates[0].sha1_fingerprint]
  url             = aws_eks_cluster.main.identity[0].oidc[0].issuer
}

data "aws_iam_policy_document" "pod_assume_role" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.eks.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${replace(aws_iam_openid_connect_provider.eks.url, "https://", "")}:sub"
      values   = ["system:serviceaccount:my-namespace:my-service-account"]
    }
    condition {
      test     = "StringEquals"
      variable = "${replace(aws_iam_openid_connect_provider.eks.url, "https://", "")}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}
```

Annotate the Kubernetes ServiceAccount:
```bash
kubectl annotate serviceaccount my-service-account \
  -n my-namespace \
  eks.amazonaws.com/role-arn=arn:aws:iam::123456789012:role/my-pod-role \
  --overwrite
```

After fixing, delete and recreate pods so the webhook re-injects the token volume.

---

## EMR on EKS Virtual Cluster Job Failure — Karpenter Node Provisioning
<!--
id: emr-eks-virtual-cluster-failure
service: eks-emr
error_codes: ["NodeNotReady", "ProvisioningFailed", "EMRContainers.JobRun.FAILED"]
doc_type: runbook
severity: critical
reference_url: https://docs.aws.amazon.com/emr/latest/EMR-on-EKS-DevelopmentGuide/emr-eks-troubleshoot.html
-->

**Symptoms**

EMR on EKS job runs transition immediately to `FAILED` state. The EMR console shows:
```
EMRContainers.JobRun.FAILED: Driver pod failed with exit code 1
```
Or Karpenter logs show:
```
NodeNotReady: node did not become ready within timeout
ProvisioningFailed: unable to find instance type satisfying requirements
```
Spark driver or executor pods are stuck in `Pending` for more than 5 minutes before the job is cancelled.

**Root Cause**

1. **Karpenter NodePool instance type constraints**: The NodePool's `requirements` block excludes instance types with sufficient CPU/memory for EMR driver/executor pods. EMR on EKS defaults to requesting `m5.xlarge`-class resources.
2. **Spot interruption cascade**: When all requested Spot capacity types are unavailable in the AZ, Karpenter cannot provision replacements if `capacityType` is pinned to `spot` only.
3. **EMR execution role missing `ec2:RunInstances` or `eks:DescribeNodegroup`**: The virtual cluster's job execution role lacks permissions to describe node groups, causing the job controller to time out.
4. **Namespace RBAC misconfiguration**: The EMR service role is not bound to the `emr-containers` namespace with the correct `ClusterRoleBinding`.

**Diagnostic AWS CLI**

```bash
# 1. Check job run details
aws emr-containers describe-job-run \
  --virtual-cluster-id <vc-id> \
  --id <job-run-id> \
  --region us-east-1

# 2. Check pending pods in the EMR namespace
kubectl get pods -n emr-jobs --field-selector=status.phase=Pending

# 3. Describe a pending pod for scheduling events
kubectl describe pod <spark-driver-pod> -n emr-jobs | tail -30

# 4. Tail Karpenter provisioner logs
kubectl logs -n karpenter -l app.kubernetes.io/name=karpenter --tail=100 | grep -E "NodePool|ProvisioningFailed|Error"

# 5. Verify virtual cluster mapping
aws emr-containers list-virtual-clusters --region us-east-1 \
  --query "virtualClusters[?state=='RUNNING']"

# 6. Check job execution role trust
aws iam get-role --role-name EMRContainersJobExecutionRole \
  --query "Role.AssumeRolePolicyDocument"
```

**Remediation (Terraform / Config)**

Fix the Karpenter NodePool to include on-demand fallback and broader instance families:

```hcl
resource "kubectl_manifest" "emr_node_pool" {
  yaml_body = <<-YAML
    apiVersion: karpenter.sh/v1beta1
    kind: NodePool
    metadata:
      name: emr-spark
    spec:
      template:
        spec:
          requirements:
            - key: karpenter.sh/capacity-type
              operator: In
              values: ["spot", "on-demand"]
            - key: node.kubernetes.io/instance-type
              operator: In
              values: ["m5.xlarge", "m5.2xlarge", "m5a.xlarge", "m5a.2xlarge",
                       "m6i.xlarge", "m6i.2xlarge", "r5.xlarge", "r5.2xlarge"]
            - key: topology.kubernetes.io/zone
              operator: In
              values: ["us-east-1a", "us-east-1b", "us-east-1c"]
      limits:
        cpu: "200"
        memory: "800Gi"
      disruption:
        consolidationPolicy: WhenEmpty
        consolidateAfter: 30s
  YAML
}
```

Ensure the EMR execution role trust policy allows `emr-containers.amazonaws.com`:
```bash
aws emr-containers update-role-trust-policy \
  --cluster-name my-eks-cluster \
  --namespace emr-jobs \
  --role-name EMRContainersJobExecutionRole \
  --region us-east-1
```

---

## EKS CoreDNS Throttling — DNS Resolution Failures at Scale
<!--
id: eks-coredns-throttling
service: eks-emr
error_codes: ["SERVFAIL", "i/o timeout", "dial tcp: lookup"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/eks/latest/userguide/coredns.html
-->

**Symptoms**

Application pods log intermittent DNS resolution errors:
```
dial tcp: lookup my-service.my-namespace.svc.cluster.local on 172.20.0.10:53: i/o timeout
dial tcp: lookup s3.amazonaws.com: SERVFAIL
```
`kubectl top pods -n kube-system` shows CoreDNS pods at high CPU. Under load, some requests take >5 seconds and time out. The VPC DNS resolver (`.2` address) starts logging `PacketTooLarge` or throttling metrics in CloudWatch.

**Root Cause**

1. **Default CoreDNS replica count is 2**: At scale (>200 pods), two replicas are insufficient for the query rate. Each pod generates ~1 DNS query/second baseline, plus external lookups.
2. **ndots:5 default search path**: The default pod `resolv.conf` has `ndots:5`, causing every short hostname to generate 5 sequential DNS queries before falling back to the absolute name.
3. **NodeLocal DNSCache not enabled**: Without node-local caching, all DNS traffic hits the CoreDNS ClusterIP (via iptables DNAT), creating a bottleneck.
4. **Route 53 Resolver throttling**: Each EC2 instance is limited to 1,024 packets/second to the VPC DNS resolver. Large nodes running many pods can saturate this.

**Diagnostic AWS CLI**

```bash
# 1. Check CoreDNS pod resource usage
kubectl top pods -n kube-system -l k8s-app=kube-dns

# 2. Check CoreDNS error logs
kubectl logs -n kube-system -l k8s-app=kube-dns --tail=200 | grep -E "SERVFAIL|timeout|error"

# 3. Check current replica count
kubectl get deployment coredns -n kube-system

# 4. Run a DNS benchmark from a debug pod
kubectl run dnsperf --image=infoblox/dnsperf:latest --restart=Never -it --rm -- \
  dnsperf -s 172.20.0.10 -d /dev/stdin <<< "kubernetes.default.svc.cluster.local A"

# 5. Check VPC DNS packet drop metrics
aws cloudwatch get-metric-statistics \
  --namespace AWS/EC2 \
  --metric-name NetworkPacketsIn \
  --dimensions Name=InstanceId,Value=i-0abc123 \
  --start-time $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Sum
```

**Remediation (Terraform / Config)**

Scale CoreDNS and configure NodeLocal DNSCache:

```bash
# Scale CoreDNS replicas
kubectl scale deployment coredns -n kube-system --replicas=4

# Set HPA for auto-scaling
kubectl autoscale deployment coredns -n kube-system \
  --min=2 --max=10 --cpu-percent=70
```

Patch pods to reduce ndots and add search domain optimization:
```yaml
# In pod spec or via admission webhook
dnsConfig:
  options:
    - name: ndots
      value: "2"
    - name: single-request-reopen
```

Enable NodeLocal DNSCache via EKS add-on:
```bash
aws eks create-addon \
  --cluster-name my-cluster \
  --addon-name coredns \
  --resolve-conflicts OVERWRITE \
  --configuration-values '{"replicaCount":4,"resources":{"limits":{"cpu":"200m","memory":"256Mi"}}}'
```

Deploy NodeLocal DNSCache DaemonSet to cache DNS on each node and reduce CoreDNS load by up to 80%.

---

## EKS IRSA OIDC Federation Trust Configuration Errors
<!--
id: eks-irsa-oidc-trust-error
service: eks-emr
error_codes: ["AccessDenied", "WebIdentityErr", "TokenExpiredError"]
doc_type: runbook
severity: high
reference_url: https://docs.aws.amazon.com/eks/latest/userguide/enable-iam-roles-for-service-accounts.html
-->

**Symptoms**

Pods fail with AWS SDK errors despite having a ServiceAccount annotation:
```
WebIdentityErr: failed to retrieve credentials
caused by: AccessDenied: Not authorized to perform sts:AssumeRoleWithWebIdentity
TokenExpiredError: Token is expired
```
`AWS_ROLE_ARN` and `AWS_WEB_IDENTITY_TOKEN_FILE` are present in the pod environment, but `aws sts get-caller-identity` inside the container returns an error.

**Root Cause**

1. **Token expiry**: Projected service account tokens default to a 24-hour expiry. If `expirationSeconds` is set too low or the pod has been running longer than the token TTL without renewal, STS rejects the token.
2. **Wrong OIDC thumbprint**: The IAM OIDC provider was registered with an incorrect or expired TLS thumbprint for the issuer endpoint. AWS rejects the token signature verification.
3. **Condition key case sensitivity**: The trust policy uses `StringLike` instead of `StringEquals` on the `:sub` condition, or the namespace/SA name has a typo.
4. **Multiple OIDC providers**: A cluster was recreated and the old OIDC provider ARN is still referenced in role trust policies, while the new cluster has a different issuer URL.

**Diagnostic AWS CLI**

```bash
# 1. Decode the projected token to check expiry
kubectl exec -n my-namespace <pod> -- cat $AWS_WEB_IDENTITY_TOKEN_FILE \
  | cut -d. -f2 | base64 -d 2>/dev/null | python3 -m json.tool | grep -E "exp|iss|sub"

# 2. Compare issuer in token vs registered OIDC provider
aws iam list-open-id-connect-providers --output json \
  | jq -r '.OpenIDConnectProviderList[].Arn' \
  | xargs -I{} aws iam get-open-id-connect-provider --open-id-connect-provider-arn {}

# 3. Check the role's trust policy conditions
aws iam get-role --role-name my-pod-role \
  --query "Role.AssumeRolePolicyDocument.Statement[*].Condition"

# 4. Simulate the AssumeRoleWithWebIdentity call
TOKEN_FILE=$(kubectl exec -n my-namespace <pod> -- printenv AWS_WEB_IDENTITY_TOKEN_FILE)
TOKEN=$(kubectl exec -n my-namespace <pod> -- cat $TOKEN_FILE)
aws sts assume-role-with-web-identity \
  --role-arn $AWS_ROLE_ARN \
  --role-session-name test-session \
  --web-identity-token "$TOKEN" \
  --region us-east-1

# 5. Update thumbprint if stale
OIDC_ARN=$(aws iam list-open-id-connect-providers \
  --query "OpenIDConnectProviderList[0].Arn" --output text)
NEW_THUMBPRINT=$(openssl s_client -connect oidc.eks.us-east-1.amazonaws.com:443 \
  -servername oidc.eks.us-east-1.amazonaws.com </dev/null 2>/dev/null \
  | openssl x509 -fingerprint -noout -sha1 | sed 's/.*=//' | tr -d ':' | tr '[:upper:]' '[:lower:]')
aws iam update-open-id-connect-provider-thumbprint \
  --open-id-connect-provider-arn $OIDC_ARN \
  --thumbprint-list $NEW_THUMBPRINT
```

**Remediation (Terraform / Config)**

Enforce token refresh and correct trust policy:

```hcl
resource "aws_iam_role" "pod_role" {
  name = "my-pod-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.eks.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "${local.oidc_host}:sub" = "system:serviceaccount:${var.namespace}:${var.service_account_name}"
          "${local.oidc_host}:aud" = "sts.amazonaws.com"
        }
      }
    }]
  })
}
```

For token expiry issues, configure a shorter `expirationSeconds` with automatic rotation in the ServiceAccount spec, and ensure the `BoundServiceAccountTokenVolume` feature gate is enabled (default on EKS 1.21+). The kubelet automatically rotates tokens at 80% of their TTL.
