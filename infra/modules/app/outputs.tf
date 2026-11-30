output "url" {
  description = "The app's address. Use it for the Entra redirect URI and the MCP connector (<url>/mcp)."
  value       = local.public_base_url
}

output "ecr_repository_url" {
  value = aws_ecr_repository.app.repository_url
}

output "lambda_function_name" {
  value = aws_lambda_function.app.function_name
}

output "deploy_role_arn" {
  description = "Set as the AWS_DEPLOY_ROLE_ARN variable in the GitHub repository."
  value       = aws_iam_role.deploy.arn
}

output "entra_client_secret_arn" {
  description = "Put the Microsoft client secret in this secret (see infra/README.md)."
  value       = aws_secretsmanager_secret.entra_client_secret.arn
}

output "entra_redirect_uri" {
  value = "${local.public_base_url}/signin/microsoft/callback"
}
