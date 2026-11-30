# CSnet 2.0 on AWS

One Terraform module (`modules/app`) and one environment so far (`envs/dev`, region ap-southeast-2).

| Piece | What it is |
|---|---|
| App | One container image on **AWS Lambda** with the [Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter), behind an **API Gateway HTTP API**. The same image runs locally and in any container service. |
| Database | **RDS PostgreSQL 16** (db.t4g.micro), private subnets, encrypted, TLS required, 7-day backups. RDS creates and keeps the master password in Secrets Manager. |
| Secrets | Read by the app at startup from Secrets Manager (`DATABASE_SECRET_ARN`, `ENTRA_CLIENT_SECRET_ARN`), never in environment variables or Terraform state. |
| Network | VPC with two private and two public subnets, and one NAT gateway, so the app can reach Microsoft sign-in. |
| Logs and alarms | CloudWatch logs (30 days) for the app and API Gateway, and alarms on Lambda errors and 5xx responses. Audit events are also kept in the database. |
| Deploys | GitHub Actions through OIDC (no stored AWS keys). The role can only push to this ECR repository and update this function, from `main`. |

Rough dev cost: about US$60 a month. The NAT gateway is about $35 of that, RDS about $15, and the rest is small.

## First-time setup

You need an AWS account (or a dedicated dev account), Terraform 1.10+, the AWS CLI and Docker.

### 1. Register the app with Microsoft

This needs an Entra admin in CSnet's tenant.

1. Go to Entra admin centre, then App registrations, then New registration. Use the name "CSnet 2.0 (dev)" and choose single tenant.
2. Note the **Directory (tenant) ID** and the **Application (client) ID**.
3. Under Certificates & secrets, create a **client secret**. Keep the value for step 4.
4. Under Token configuration, add the **groups** claim (Security groups), if you'll limit sign-in to a group.
5. Create a security group, for example "CSnet 2.0 configuration staff", and add the people who should have access. Note its **Object ID**.

The redirect URI comes from Terraform in step 3, and gets added afterwards.

### 2. Make a state bucket (once per account)

```bash
aws s3api create-bucket --bucket <your-state-bucket> --region ap-southeast-2 \
  --create-bucket-configuration LocationConstraint=ap-southeast-2
aws s3api put-bucket-versioning --bucket <your-state-bucket> --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket <your-state-bucket> \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

### 3. Create the environment

Lambda needs an image to exist before the function can be created, so the first run is in two steps.

```bash
cd infra/envs/dev
cp terraform.tfvars.example terraform.tfvars        # fill in the ids from step 1
terraform init -backend-config="bucket=<your-state-bucket>"

# a) the image repository only
terraform apply -target=module.app.aws_ecr_repository.app

# b) push a first image, tagged "bootstrap"
REPO=$(terraform output -raw ecr_repository_url 2>/dev/null || aws ecr describe-repositories --repository-names csnet2-dev --query 'repositories[0].repositoryUri' --output text)
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "${REPO%%/*}"
docker build -f ../../../apps/server/Dockerfile.lambda -t "$REPO:bootstrap" ../../..
docker push "$REPO:bootstrap"

# c) everything else
terraform apply
```

### 4. Finish the Microsoft setup

```bash
# the client secret from step 1
aws secretsmanager put-secret-value --secret-id "$(terraform output -raw entra_client_secret_arn)" --secret-string '<client secret value>'
terraform output entra_redirect_uri
```

1. In the app registration, go to Authentication, then Add a platform, then Web, and enter that redirect URI.
2. Restart the function so it reads the secret: `aws lambda update-function-configuration --function-name csnet2-dev --description "secret set $(date +%F)"`.

### 5. Connect GitHub deploys

In the repository, go to Settings, then Secrets and variables, then Actions, then Variables. Add:

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `terraform output -raw deploy_role_arn` |
| `ECR_REPOSITORY_URL` | `terraform output -raw ecr_repository_url` |
| `LAMBDA_FUNCTION_NAME` | `csnet2-dev` |
| `DEV_URL` | `terraform output -raw url` |

From then on, every change to `main` that passes CI is deployed to dev, and checked at `/health`.

## Using dev

- **Web app:** open the `url` output and sign in with your Microsoft account. You must be in the staff group if you set one.
- **Claude:** add a custom connector with `<url>/mcp`.
- Dev loads the made-up demo organisations (`seed_demo_data = true`). Production refuses demo data.

## Before UAT and production

- Copy `envs/dev` to `envs/uat` and `envs/prod` with their own names and tfvars. For production, also:
  - set `db_deletion_protection = true` and `multi_az = true`
  - use one NAT gateway per availability zone
  - use a larger database instance
- Add a custom domain (API Gateway custom domain + ACM certificate) and use it as `PUBLIC_BASE_URL`.
- Add an SNS topic to the alarms so they notify someone.
- If traffic grows, put RDS Proxy between Lambda and the database.
