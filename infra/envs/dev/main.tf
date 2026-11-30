terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  # State in S3 with S3-native locking. Create the bucket once (see infra/README.md), then:
  #   terraform init -backend-config="bucket=<state bucket>"
  backend "s3" {
    key          = "csnet2/dev/terraform.tfstate"
    region       = "ap-southeast-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-southeast-2"
  default_tags {
    tags = {
      Application = "csnet2"
      Environment = "dev"
      ManagedBy   = "terraform"
    }
  }
}

module "app" {
  source = "../../modules/app"

  name                    = "csnet2-dev"
  app_environment         = "dev"
  entra_tenant_id         = var.entra_tenant_id
  entra_client_id         = var.entra_client_id
  entra_allowed_group_ids = var.entra_allowed_group_ids
  github_repository       = var.github_repository
  seed_demo_data          = true
  db_deletion_protection  = false
}

variable "entra_tenant_id" {
  type = string
}

variable "entra_client_id" {
  type = string
}

variable "entra_allowed_group_ids" {
  type    = list(string)
  default = []
}

variable "github_repository" {
  type    = string
  default = "alvaromazcsnet/csnetnew"
}

output "url" {
  value = module.app.url
}

output "ecr_repository_url" {
  value = module.app.ecr_repository_url
}

output "lambda_function_name" {
  value = module.app.lambda_function_name
}

output "deploy_role_arn" {
  value = module.app.deploy_role_arn
}

output "entra_client_secret_arn" {
  value = module.app.entra_client_secret_arn
}

output "entra_redirect_uri" {
  value = module.app.entra_redirect_uri
}
