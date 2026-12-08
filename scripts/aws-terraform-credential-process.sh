#!/usr/bin/env bash
# credential_process for the `personal-terraform` profile: assume the scoped Terraform role
# with the long-lived key in the login keychain. The role ARN stays in ~/.config/terraform.
set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

role_arn=$(cat "${HOME}/.config/terraform/personal-role-arn") || {
  echo 'aws-terraform-credential-process: run scripts/setup-terraform-personal.sh first' >&2
  exit 1
}

key=$(security find-generic-password -w -a personal -s aws-cost-credential | base64 --decode) || {
  echo 'aws-terraform-credential-process: no aws-cost-credential item in the login keychain' >&2
  exit 1
}

export AWS_ACCESS_KEY_ID
export AWS_SECRET_ACCESS_KEY
AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$key")
AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$key")
unset AWS_PROFILE AWS_SESSION_TOKEN AWS_VAULT

aws sts assume-role \
  --role-arn "$role_arn" \
  --role-session-name terraform \
  --duration-seconds 3600 \
  --output json |
  jq '{Version: 1, AccessKeyId: .Credentials.AccessKeyId, SecretAccessKey: .Credentials.SecretAccessKey, SessionToken: .Credentials.SessionToken, Expiration: .Credentials.Expiration}'
