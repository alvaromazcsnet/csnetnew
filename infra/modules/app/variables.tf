variable "name" {
  description = "Prefix for every resource, for example csnet2-dev."
  type        = string
}

variable "app_environment" {
  description = "dev, uat or production. Passed to the app as APP_ENVIRONMENT."
  type        = string
  validation {
    condition     = contains(["dev", "uat", "production"], var.app_environment)
    error_message = "app_environment must be dev, uat or production."
  }
}

variable "vpc_cidr" {
  type    = string
  default = "10.42.0.0/16"
}

variable "image_tag" {
  description = "Tag of the image in ECR to run. The deploy workflow changes this; Terraform only sets the first one."
  type        = string
  default     = "bootstrap"
}

variable "entra_tenant_id" {
  description = "CSnet's Microsoft Entra tenant id."
  type        = string
}

variable "entra_client_id" {
  description = "Application (client) id of the CSnet 2.0 app registration."
  type        = string
}

variable "entra_allowed_group_ids" {
  description = "Entra group object ids whose members may sign in. Empty allows anyone in the tenant."
  type        = list(string)
  default     = []
}

variable "seed_demo_data" {
  description = "Load made-up demo organisations at startup. Refused on production by the app itself."
  type        = bool
  default     = false
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "db_deletion_protection" {
  type    = bool
  default = true
}

variable "lambda_reserved_concurrency" {
  description = "Caps simultaneous instances, and so database connections (instances x DB_POOL_MAX)."
  type        = number
  default     = 10
}

variable "github_repository" {
  description = "owner/repo allowed to deploy through GitHub Actions OIDC."
  type        = string
}

variable "github_branch" {
  type    = string
  default = "main"
}

variable "create_github_oidc_provider" {
  description = "The GitHub OIDC provider exists once per AWS account. Set false if another stack already created it."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  type    = number
  default = 30
}
