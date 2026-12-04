# AWS workload identity and audit replay

Which AWS role session read an S3 object, and can we still identify it after the audit logs are redacted? This example joins GitHub Actions OIDC session issuance in AWS STS to S3 `GetObject` events. The offline replay uses hand-authored synthetic records. [Terraform](terraform/) defines the dedicated AWS sandbox for a later live run.

## Architecture

GitHub Actions requests a token with audience `sts.amazonaws.com`. Both IAM roles trust the GitHub OIDC provider and use `StringEquals` on the audience and the exact subject `repo:OWNER/REPO:ref:refs/heads/BRANCH`. Set `github_repository` to `OWNER@OWNER_ID/REPO@REPO_ID` for repositories with immutable subjects. Use a protected branch and jobs with branch-shaped subjects. Any job able to mint a matching token can request either role. [AWS IAM condition keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html) · [GitHub OIDC configuration for AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)

The Ledger role can read only `ledger.txt` and the Build role can read only `build.txt` in the private demo bucket. A multi-Region trail sends management events and demo-bucket `GetObject` data events to a separate private audit bucket. The data selector combines `AWS::S3::Object` with the demo bucket ARN and a trailing slash. Neither workload role has permissions on the audit bucket. [CloudTrail data selectors](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html) · [CloudTrail delivery bucket policy](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/create-s3-bucket-policy-for-cloudtrail.html)

| Job | Request | Expected result | Independently assigned fixture session |
| --- | --- | --- | --- |
| Ledger | `GetObject ledger.txt` | Allowed | `fixture-sts-ledger` |
| Build | `GetObject build.txt` | Allowed | `fixture-sts-build` |
| Build | `GetObject ledger.txt` | `AccessDenied` | `fixture-sts-build` |

AWS's OIDC event example shows `AssumeRoleWithWebIdentity` with `requestParameters.roleSessionName` and `responseElements.credentials.accessKeyId`. The latter joins to `userIdentity.accessKeyId` on the S3 request. CloudTrail documents that the caller's access key ID can be absent or empty. AWS also describes logging S3 `AccessDenied` data events. Delivery of the denied event and the presence of its join field under this exact selector are live verification targets. [AWS STS OIDC audit event](https://docs.aws.amazon.com/IAM/latest/UserGuide/cloudtrail-integration.html) · [CloudTrail identity fields](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-user-identity.html) · [Amazon S3 CloudTrail event details](https://docs.aws.amazon.com/AmazonS3/latest/userguide/cloudtrail-logging-understanding-s3-entries.html) · [S3 data event failures](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-s3-data-events-governance.html)

## Offline replay

From the repository root with Node.js 22 or newer, run both commands. The [fixture](baseline.json) contains five records. The [contract](contract.json) assigns sessions from the job plan above, independently of the access key fields. The replay keeps a small set of audit fields, including event IDs and denial codes, and replaces both join fields with deterministic HMACs. The built-in HMAC key is public fixture material.

```sh
node examples/aws-workload-identity/replay.js consistent | node bin/joinwitness.js check --contract examples/aws-workload-identity/contract.json --baseline examples/aws-workload-identity/baseline.json --candidate -
node examples/aws-workload-identity/replay.js swapped | node bin/joinwitness.js check --contract examples/aws-workload-identity/contract.json --baseline examples/aws-workload-identity/baseline.json --candidate -
```

| Replay | Expected JoinWitness output |
| --- | --- |
| `consistent` | `PASS`, 3/3 correct, exit 0 |
| `swapped` | `REGRESSION`, 1/3 correct, exit 1. Both successful reads have exactly one match, each to the other job's session. The denied attempt keeps the Build session. |

The standard `node --test` suite runs both cases through the CLI and checks the exact matched session IDs, the preserved denial and removal of the raw fixture credentials.

Terraform's local schema checks use `terraform -chdir=examples/aws-workload-identity/terraform fmt -check`, `terraform -chdir=examples/aws-workload-identity/terraform init -backend=false`, and `terraform -chdir=examples/aws-workload-identity/terraform validate`. Initialization obtains the pinned provider if needed.

## Live verification and teardown plan

1. Use a dedicated commercial AWS sandbox account with no existing GitHub OIDC provider. Set `sandbox_account_id`, `github_repository` and `github_branch` in a local `.tfvars` file. Review a Terraform plan before applying it with sandbox administrator credentials. Record the role ARNs, bucket names and trail name from the outputs. CloudTrail data events and S3 storage can incur charges.
2. On the trusted branch, use a manually dispatched workflow with two isolated jobs, `id-token: write` and `aws-actions/configure-aws-credentials`. Assign each job its role ARN and a unique session name such as `jw-RUNID-ATTEMPT-ledger` or `jw-RUNID-ATTEMPT-build`. Run the three `GetObject` calls above with an AWS SDK. Record the session name, object, status and S3 `RequestId` from the SDK response metadata for each success or error. This gives independent labels without using the join field. A job dispatched from an untrusted branch should be rejected by STS. [GitHub Actions OIDC workflow setup](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
3. Check trail delivery status and download the relevant `.json.gz` files from the audit bucket's `AWSLogs/ACCOUNT_ID/CloudTrail/` prefix using sandbox administrator credentials. Find issuance records by requested role ARN and session name, and S3 events by the recorded request IDs. Select the two issuances and three attempts, deduplicate identical deliveries by `eventID`, and save them in a local `before.json`. Build a version-1 contract from those event IDs and the job manifest. A missing event or empty join key leaves live verification incomplete.
4. With a local `JOINWITNESS_REDACTION_KEY` set, run `node examples/aws-workload-identity/replay.js consistent before.json` and use its output as the candidate for `joinwitness check` with the live contract and baseline. Expect three correct matches and the denied event to retain its error code in the candidate.
5. After collecting evidence, stop the demo trail and confirm logging has stopped. Confirm the audit bucket name from the Terraform output, then empty that bucket. Review a destroy plan and run `terraform destroy` with the same sandbox variables and state. Confirm removal of the trail, both buckets, both roles and the demo OIDC provider. Remove any temporary workflow configuration and retain only the audit evidence needed for the test.

**Live question** Does this trail deliver both STS issuance records and all three S3 data events, including the denied read, with usable access key IDs so that the redacted replay still attributes every request ID to its independently recorded session?
