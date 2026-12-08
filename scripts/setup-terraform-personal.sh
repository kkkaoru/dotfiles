#!/usr/bin/env bash
# Bootstrap the scoped role Terraform uses for this account.
#
# The existing `personal` profile mints a 36h session that IAM rejects, so this reads the
# long-lived key already in the login keychain, creates/updates a Terraform-only role, and
# writes the role ARN plus a generated AWS config under ~/.config/terraform (mode 600).
# Nothing here prints or commits the account id or the key.
set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

repo="$(cd "$(dirname "$0")/.." && pwd)"
role_name="TerraformApply"
config_dir="${HOME}/.config/terraform"
role_file="${config_dir}/personal-role-arn"
aws_config="${config_dir}/aws-config"

key=$(security find-generic-password -w -a personal -s aws-cost-credential | base64 --decode) || {
  echo 'setup-terraform-personal: no aws-cost-credential item in the login keychain' >&2
  exit 1
}

export AWS_ACCESS_KEY_ID
export AWS_SECRET_ACCESS_KEY
AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$key")
AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$key")
unset AWS_PROFILE AWS_SESSION_TOKEN AWS_VAULT

identity=$(aws sts get-caller-identity --output json)
account=$(jq -r .Account <<<"$identity")
user_arn=$(jq -r .Arn <<<"$identity")
role_arn="arn:aws:iam::${account}:role/${role_name}"

trust=$(jq -nc --arg arn "$user_arn" '{
  Version: "2012-10-17",
  Statement: [{
    Effect: "Allow",
    Principal: { AWS: $arn },
    Action: "sts:AssumeRole"
  }]
}')

if aws iam get-role --role-name "$role_name" >/dev/null 2>&1; then
  aws iam update-assume-role-policy --role-name "$role_name" --policy-document "$trust"
else
  aws iam create-role --role-name "$role_name" --assume-role-policy-document "$trust" >/dev/null
fi

aws iam put-role-policy --role-name "$role_name" --policy-name "$role_name" --policy-document '{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadIam",
      "Effect": "Allow",
      "Action": ["iam:Get*", "iam:List*"],
      "Resource": "*"
    },
    {
      "Sid": "ManagePolicies",
      "Effect": "Allow",
      "Action": [
        "iam:CreatePolicy",
        "iam:CreatePolicyVersion",
        "iam:DeletePolicy",
        "iam:DeletePolicyVersion",
        "iam:SetDefaultPolicyVersion",
        "iam:TagPolicy",
        "iam:UntagPolicy"
      ],
      "Resource": "*"
    },
    {
      "Sid": "AttachPolicies",
      "Effect": "Allow",
      "Action": [
        "iam:AttachGroupPolicy",
        "iam:DetachGroupPolicy",
        "iam:AttachUserPolicy",
        "iam:DetachUserPolicy"
      ],
      "Resource": "*"
    },
    {
      "Sid": "Budgets",
      "Effect": "Allow",
      "Action": ["budgets:*"],
      "Resource": "*"
    },
    {
      "Sid": "Identity",
      "Effect": "Allow",
      "Action": ["sts:GetCallerIdentity"],
      "Resource": "*"
    }
  ]
}'

mkdir -p "$config_dir"
chmod 700 "$config_dir"
printf '%s\n' "$role_arn" >"$role_file"
chmod 600 "$role_file"

cat >"$aws_config" <<EOF
[profile personal-terraform]
region = ap-northeast-1
credential_process = ${repo}/scripts/aws-terraform-credential-process.sh
EOF
chmod 600 "$aws_config"

echo "ready: ${role_name} role and ~/.config/terraform/aws-config"
