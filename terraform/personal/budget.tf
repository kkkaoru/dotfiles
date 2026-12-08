resource "aws_budgets_budget" "bedrock" {
  name         = "bedrock-monthly-cap"
  budget_type  = "COST"
  limit_amount = var.bedrock_monthly_limit_usd
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "Service"
    values = var.bedrock_service_names
  }
}
