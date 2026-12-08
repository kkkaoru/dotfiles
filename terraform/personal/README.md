# Personal AWS guardrails

Terraform for account-wide Bedrock shutdown and a monthly Bedrock budget.

No account id, role ARN, IAM user/group name, or state is committed. The apply profile and
role ARN are generated locally by `scripts/setup-terraform-personal.sh` under
`~/.config/terraform`; the key stays in the login keychain.

## First run

```sh
./scripts/setup-terraform-personal.sh
cd terraform/personal
terraform init
terraform apply -var='blocked_group_names=["<admin-group>"]' -var='blocked_user_names=["<iam-user>"]'
```

The deny policy is attached to every named group/user. `DenyAllBedrock` denies
`bedrock:*`, `bedrock-runtime:*`, `bedrock-agent:*`, and `bedrock-agent-runtime:*`, so
existing sessions cannot invoke a model. The budget (`bedrock-monthly-cap`) is a $1
ceiling; the IAM deny is the hard stop. Add notification subscribers in the console if
you also want email/SNS alerts.

To add or remove a principal, rerun `apply` with the new variable lists. Terraform removes
the old attachments.

## State

State stays local (`terraform/personal/terraform.tfstate`) and is ignored by Git. It
contains the account id and resource ARNs, so do not commit it or copy it into a shared
bucket without encryption and access controls.
