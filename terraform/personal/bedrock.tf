data "aws_iam_policy_document" "deny_bedrock" {
  statement {
    sid    = "DenyAllBedrock"
    effect = "Deny"

    actions = [
      "bedrock:*",
      "bedrock-runtime:*",
      "bedrock-agent:*",
      "bedrock-agent-runtime:*",
    ]

    resources = ["*"]
  }
}

resource "aws_iam_policy" "deny_bedrock" {
  name        = "DenyBedrock"
  description = "Deny every Amazon Bedrock API so no model can be invoked from this account."
  policy      = data.aws_iam_policy_document.deny_bedrock.json
}

data "aws_iam_group" "blocked" {
  for_each   = toset(var.blocked_group_names)
  group_name = each.value
}

data "aws_iam_user" "blocked" {
  for_each  = toset(var.blocked_user_names)
  user_name = each.value
}

resource "aws_iam_group_policy_attachment" "deny_bedrock" {
  for_each   = data.aws_iam_group.blocked
  group      = each.value.group_name
  policy_arn = aws_iam_policy.deny_bedrock.arn
}

resource "aws_iam_user_policy_attachment" "deny_bedrock" {
  for_each   = data.aws_iam_user.blocked
  user       = each.value.user_name
  policy_arn = aws_iam_policy.deny_bedrock.arn
}
