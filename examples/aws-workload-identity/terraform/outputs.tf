output "workload_role_arns" {
  value = { for name, role in aws_iam_role.workload : name => role.arn }
}

output "demo_bucket" {
  value = aws_s3_bucket.demo.id
}

output "audit_bucket" {
  value = aws_s3_bucket.audit.id
}

output "trail_name" {
  value = aws_cloudtrail.demo.name
}
