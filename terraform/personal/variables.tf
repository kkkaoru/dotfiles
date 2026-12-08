variable "region" {
  description = "AWS region for the budget and IAM calls."
  type        = string
  default     = "ap-northeast-1"
}

variable "aws_profile" {
  description = "Local profile that assumes the scoped Terraform role."
  type        = string
  default     = "personal-terraform"
}

variable "aws_config_file" {
  description = "Generated AWS config holding only the Terraform profile. Kept outside Git."
  type        = string
  default     = "~/.config/terraform/aws-config"
}

variable "blocked_group_names" {
  description = "IAM groups whose members must not call Bedrock."
  type        = list(string)
  default     = []
}

variable "blocked_user_names" {
  description = "IAM users who must not call Bedrock."
  type        = list(string)
  default     = []
}

variable "bedrock_monthly_limit_usd" {
  description = "Monthly Bedrock budget. The IAM deny is the hard stop; this is the alarm."
  type        = string
  default     = "1"
}

variable "bedrock_service_names" {
  description = "Cost Explorer service names that make up Bedrock spend."
  type        = list(string)
  default = [
    "Amazon Bedrock",
    "Claude Haiku 4.5 (Amazon Bedrock Edition)",
    "Claude Opus 4.5 (Amazon Bedrock Edition)",
    "Claude Opus 4.6 (Amazon Bedrock Edition)",
    "Claude Sonnet 4.5 (Amazon Bedrock Edition)",
    "Claude Sonnet 4.6 (Amazon Bedrock Edition)",
  ]
}
