# Ingrain's sign-in: a Cognito user pool (email sign-up, Cognito's managed login page) in the home lab's AWS
# account. The page signs in with the authorization-code flow plus PKCE through a public client (no secret);
# the server checks the access tokens it issues.
#
#   tofu -chdir=infra init && tofu -chdir=infra apply   (after `aws sso login --profile homelab`)
#
# shortcut: state is local and gitignored, as the homelab repo's is; if it is lost, `tofu import` the pool,
# domain and client by id. Move it to an S3 backend if a second machine ever applies this.

terraform {
  required_version = ">= 1.8"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region  = "us-east-2"
  profile = "homelab"
  default_tags {
    tags = { project = "ingrain", managed-by = "opentofu" }
  }
}

locals {
  # The page's own address is where sign-in and sign-out return to; the local ones are `vite` and `vite preview`.
  app_urls = ["https://ingrain.rascaltwo.com/", "http://localhost:5173/", "http://127.0.0.1:4173/"]
}

resource "aws_cognito_user_pool" "ingrain" {
  name                     = "ingrain"
  user_pool_tier           = "ESSENTIALS" # managed login (the new hosted page) needs Essentials or above
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  deletion_protection      = "ACTIVE" # the pool holds every account; deleting it is never a plan side effect

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_domain" "ingrain" {
  domain                = "ingrain-rascaltwo" # a free prefix domain: https://ingrain-rascaltwo.auth.us-east-2.amazoncognito.com
  user_pool_id          = aws_cognito_user_pool.ingrain.id
  managed_login_version = 2
}

resource "aws_cognito_user_pool_client" "page" {
  name                                 = "ingrain-page"
  user_pool_id                         = aws_cognito_user_pool.ingrain.id
  generate_secret                      = false # a browser can't keep a secret; PKCE stands in for it
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = local.app_urls
  logout_urls                          = local.app_urls
  explicit_auth_flows                  = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors        = "ENABLED"
  enable_token_revocation              = true
  refresh_token_validity               = 30 # days: stay signed in for a month of study without re-entering a password
}

# Managed login v2 shows nothing until the client has a branding style; Cognito's own look is enough for v1.
resource "aws_cognito_managed_login_branding" "page" {
  user_pool_id                = aws_cognito_user_pool.ingrain.id
  client_id                   = aws_cognito_user_pool_client.page.id
  use_cognito_provided_values = true
}

output "user_pool_id" {
  value = aws_cognito_user_pool.ingrain.id
}
output "client_id" {
  value = aws_cognito_user_pool_client.page.id
}
output "login_domain" {
  value = "https://${aws_cognito_user_pool_domain.ingrain.domain}.auth.us-east-2.amazoncognito.com"
}
