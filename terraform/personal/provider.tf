provider "aws" {
  region  = var.region
  profile = var.aws_profile

  # The profile and role ARN are generated locally by
  # scripts/setup-terraform-personal.sh, so no account id is in this repository.
  shared_config_files = [pathexpand(var.aws_config_file)]
}

data "aws_caller_identity" "current" {}
