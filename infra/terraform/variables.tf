variable "region" {
  type    = string
  default = "sa-east-1"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "domain" {
  description = "Domínio raiz já hospedado no Route 53 (ex.: cotaseg.dev). Gera app.<domínio> e api.<domínio>."
  type        = string
}

variable "image_tag" {
  description = "Tag das imagens no ECR (o SHA do commit, no deploy)."
  type        = string
}

variable "github_repository" {
  description = "owner/repo autorizado a assumir o papel de deploy via OIDC."
  type        = string
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "mq_instance_type" {
  type    = string
  default = "mq.t3.micro"
}

variable "otel_endpoint" {
  description = "Endpoint OTLP/HTTP do coletor de traces (ex.: um ADOT Collector). Vazio = tracing desligado."
  type        = string
  default     = ""
}

variable "redis_node_type" {
  type    = string
  default = "cache.t4g.micro"
}

variable "api_desired_count" {
  type    = number
  default = 2
}

variable "worker_desired_count" {
  type    = number
  default = 2
}

variable "mail_from" {
  type    = string
  default = null
}

locals {
  name      = "cotaseg-${var.environment}"
  app_host  = "app.${var.domain}"
  api_host  = "api.${var.domain}"
  mail_from = coalesce(var.mail_from, "no-reply@${var.domain}")
  azs       = slice(data.aws_availability_zones.available.names, 0, 2)
}

data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_caller_identity" "current" {}
