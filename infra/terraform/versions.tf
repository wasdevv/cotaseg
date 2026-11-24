terraform {
  required_version = ">= 1.6"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 5.80" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # Estado remoto: `terraform init -backend-config=backend.hcl` (bucket/tabela de lock criados à parte).
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "cotaseg", Environment = var.environment, ManagedBy = "terraform" }
  }
}
