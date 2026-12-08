output "deny_policy_name" {
  value = aws_iam_policy.deny_bedrock.name
}

output "bedrock_budget_name" {
  value = aws_budgets_budget.bedrock.name
}
