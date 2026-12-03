#!/usr/bin/env bash
# credential_process for the `personal` profile: mint a 36h STS session from the IAM user's key,
# which lives in the login keychain, so nothing in the AWS path depends on aws-vault.
set -euo pipefail
# Dock-launched callers get no shell PATH; aws and jq are in Homebrew, security in /usr/bin.
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

# The item holds the key JSON base64-encoded: `security` mangles quoted JSON on the way in.
key=$(security find-generic-password -w -a personal -s aws-cost-credential | base64 --decode) || {
  echo 'aws-credential-process: no aws-cost-credential item in the login keychain' >&2
  exit 1
}

# The long-lived key stays in this process's environment; the CLI only sees a session.
AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$key")
AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$key")
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
unset AWS_PROFILE AWS_SESSION_TOKEN AWS_VAULT

aws sts get-session-token --duration-seconds 129600 --output json |
  jq '{Version: 1, AccessKeyId: .Credentials.AccessKeyId, SecretAccessKey: .Credentials.SecretAccessKey, SessionToken: .Credentials.SessionToken, Expiration: .Credentials.Expiration}'
