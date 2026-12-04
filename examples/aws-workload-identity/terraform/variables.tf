variable "sandbox_account_id" {
  type        = string
  description = "The dedicated AWS sandbox account this configuration may manage."

  validation {
    condition     = can(regex("^[0-9]{12}$", var.sandbox_account_id))
    error_message = "Use the 12-digit AWS sandbox account ID."
  }
}

variable "aws_region" {
  type        = string
  description = "AWS commercial Region for the buckets and the CloudTrail home Region."
  default     = "us-east-1"
}

variable "github_repository" {
  type        = string
  description = "Repository segment of the GitHub OIDC subject, with immutable IDs when the repository uses them."

  validation {
    condition     = can(regex("^([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+@[0-9]+/[A-Za-z0-9_.-]+@[0-9]+)$", var.github_repository))
    error_message = "Use one exact GitHub repository in OWNER/REPO or OWNER@OWNER_ID/REPO@REPO_ID form."
  }
}

variable "github_branch" {
  type        = string
  description = "Exact GitHub branch name, without the refs/heads/ prefix."
  default     = "main"

  validation {
    condition     = can(regex("^[A-Za-z0-9_./-]+$", var.github_branch)) && !startswith(var.github_branch, "refs/")
    error_message = "Use the unqualified name of one GitHub branch."
  }
}
