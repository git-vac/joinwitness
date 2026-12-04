terraform {
  required_version = ">= 1.5, < 2.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.28.0"
    }
  }
}

provider "aws" {
  region              = var.aws_region
  allowed_account_ids = [var.sandbox_account_id]
}

locals {
  github_issuer  = "token.actions.githubusercontent.com"
  github_subject = "repo:${var.github_repository}:ref:refs/heads/${var.github_branch}"
  objects = {
    ledger = "ledger.txt"
    build  = "build.txt"
  }
  trail_name = "joinwitness-workload-identity"
  trail_arn  = "arn:aws:cloudtrail:${var.aws_region}:${var.sandbox_account_id}:trail/${local.trail_name}"
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.github_issuer}"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "workload" {
  for_each = local.objects
  name     = "joinwitness-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "${local.github_issuer}:aud" = "sts.amazonaws.com"
          "${local.github_issuer}:sub" = local.github_subject
        }
      }
    }]
  })
}

resource "aws_s3_bucket" "demo" {
  bucket_prefix = "joinwitness-demo-"
}

resource "aws_s3_bucket" "audit" {
  bucket_prefix = "joinwitness-audit-"
}

resource "aws_s3_bucket_public_access_block" "private" {
  for_each = {
    demo  = aws_s3_bucket.demo.id
    audit = aws_s3_bucket.audit.id
  }

  bucket                  = each.value
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_object" "demo" {
  for_each = local.objects

  bucket       = aws_s3_bucket.demo.id
  key          = each.value
  content      = "Synthetic JoinWitness sandbox object for the ${each.key} workload."
  content_type = "text/plain"
}

resource "aws_iam_role_policy" "read_own_object" {
  for_each = local.objects
  name     = "read-own-demo-object"
  role     = aws_iam_role.workload[each.key].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "s3:GetObject"
      Resource = "${aws_s3_bucket.demo.arn}/${each.value}"
    }]
  })
}

resource "aws_s3_bucket_policy" "cloudtrail_delivery" {
  bucket = aws_s3_bucket.audit.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudTrailAclCheck"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:GetBucketAcl"
        Resource  = aws_s3_bucket.audit.arn
        Condition = { StringEquals = { "aws:SourceArn" = local.trail_arn } }
      },
      {
        Sid       = "CloudTrailWrite"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.audit.arn}/AWSLogs/${var.sandbox_account_id}/*"
        Condition = {
          StringEquals = {
            "aws:SourceArn" = local.trail_arn
            "s3:x-amz-acl"  = "bucket-owner-full-control"
          }
        }
      }
    ]
  })
}

resource "aws_cloudtrail" "demo" {
  depends_on = [aws_s3_bucket_policy.cloudtrail_delivery]

  name                          = local.trail_name
  s3_bucket_name                = aws_s3_bucket.audit.id
  enable_logging                = true
  include_global_service_events = true
  is_multi_region_trail         = true

  # Include read and write management events. AWS's STS example marks issuance read-only.
  advanced_event_selector {
    name = "Management events"
    field_selector {
      field  = "eventCategory"
      equals = ["Management"]
    }
  }

  advanced_event_selector {
    name = "GetObject in the demo bucket"
    field_selector {
      field  = "eventCategory"
      equals = ["Data"]
    }
    field_selector {
      field  = "resources.type"
      equals = ["AWS::S3::Object"]
    }
    field_selector {
      field       = "resources.ARN"
      starts_with = ["${aws_s3_bucket.demo.arn}/"]
    }
    field_selector {
      field  = "eventName"
      equals = ["GetObject"]
    }
  }
}
