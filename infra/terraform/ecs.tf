resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

# Service Connect: as tarefas se acham pelo nome (sim, api) sem passar pelo ALB público.
resource "aws_service_discovery_http_namespace" "main" {
  name = local.name
}

resource "aws_ecr_repository" "app" {
  for_each             = toset(["api", "worker", "web", "sim", "migrate"])
  name                 = "cotaseg/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{ rulePriority = 1, description = "manter as 20 últimas", selection = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 20 }, action = { type = "expire" } }]
  })
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = toset(["api", "worker", "web", "sim", "migrate"])
  name              = "/ecs/${local.name}/${each.key}"
  retention_in_days = 30
}

locals {
  common_env = concat(var.otel_endpoint == "" ? [] : [{ name = "OTEL_EXPORTER_OTLP_ENDPOINT", value = var.otel_endpoint }], [
    { name = "APP_ENV", value = var.environment },
    { name = "AWS_REGION", value = var.region },
    { name = "DB_HOST", value = aws_db_instance.main.address },
    { name = "DB_NAME", value = "cotaseg" },
    { name = "DB_USER", value = "cotaseg" },
    { name = "LOG_LEVEL", value = "info" },
  ])
  db_password = [{ name = "DB_PASSWORD", valueFrom = "${aws_db_instance.main.master_user_secret[0].secret_arn}:password::" }]
  app_secret  = aws_secretsmanager_secret.app.arn
  secret_key  = { for k in ["JWT_SECRET", "GATEWAY_WEBHOOK_SECRET", "METRICS_TOKEN", "AMQP_URL", "REDIS_URL"] : k => { name = k, valueFrom = "${aws_secretsmanager_secret.app.arn}:${k}::" } }

  services = {
    api = {
      cpu = 512, memory = 1024, port = 4000, desired = var.api_desired_count
      environment = concat(local.common_env, [
        { name = "API_PORT", value = "4000" },
        { name = "CORS_ORIGIN", value = "https://${local.app_host}" },
        { name = "WEB_URL", value = "https://${local.app_host}" },
        { name = "PUBLIC_API_URL", value = "https://${local.api_host}" },
        { name = "COOKIE_SECURE", value = "true" },
        { name = "S3_BUCKET", value = aws_s3_bucket.documents.bucket },
      ])
      secrets = concat(local.db_password, [local.secret_key.JWT_SECRET, local.secret_key.GATEWAY_WEBHOOK_SECRET, local.secret_key.METRICS_TOKEN, local.secret_key.REDIS_URL])
    }
    worker = {
      cpu = 512, memory = 1024, port = 9464, desired = var.worker_desired_count
      environment = concat(local.common_env, [
        { name = "SIM_URL", value = "http://sim:4100" },
        { name = "GATEWAY_URL", value = "http://sim:4100" },
        { name = "GATEWAY_WEBHOOK_URL", value = "http://api:4000/webhooks/gateway" },
        { name = "MAILER", value = "ses" },
        { name = "MAIL_FROM", value = local.mail_from },
      ])
      secrets = concat(local.db_password, [local.secret_key.AMQP_URL, local.secret_key.REDIS_URL])
    }
    web = {
      cpu         = 256, memory = 512, port = 3100, desired = 2
      environment = []
      secrets     = []
    }
    sim = {
      cpu         = 256, memory = 512, port = 4100, desired = 1
      environment = [{ name = "SIM_PORT", value = "4100" }]
      secrets     = [local.secret_key.GATEWAY_WEBHOOK_SECRET]
    }
  }
}

resource "aws_ecs_task_definition" "svc" {
  for_each                 = local.services
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name         = each.key
    image        = "${aws_ecr_repository.app[each.key].repository_url}:${var.image_tag}"
    essential    = true
    portMappings = [{ name = each.key, containerPort = each.value.port, protocol = "tcp", appProtocol = "http" }]
    environment  = each.value.environment
    secrets      = each.value.secrets
    logConfiguration = {
      logDriver = "awslogs"
      options   = { "awslogs-group" = aws_cloudwatch_log_group.app[each.key].name, "awslogs-region" = var.region, "awslogs-stream-prefix" = each.key }
    }
  }])
}

# Tarefa avulsa: o deploy a roda (e espera terminar) antes de atualizar os serviços.
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  container_definitions = jsonencode([{
    name        = "migrate"
    image       = "${aws_ecr_repository.app["migrate"].repository_url}:${var.image_tag}"
    essential   = true
    environment = local.common_env
    secrets     = local.db_password
    logConfiguration = {
      logDriver = "awslogs"
      options   = { "awslogs-group" = aws_cloudwatch_log_group.app["migrate"].name, "awslogs-region" = var.region, "awslogs-stream-prefix" = "migrate" }
    }
  }])
}

resource "aws_ecs_service" "svc" {
  for_each        = local.services
  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.svc[each.key].arn
  desired_count   = each.value.desired
  launch_type     = "FARGATE"

  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets         = aws_subnet.private[*].id
    security_groups = [aws_security_group.tasks.id]
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
    dynamic "service" {
      for_each = contains(["api", "sim"], each.key) ? [each.key] : []
      content {
        port_name = service.value
        client_alias {
          port     = local.services[service.value].port
          dns_name = service.value
        }
      }
    }
  }

  dynamic "load_balancer" {
    for_each = contains(["api", "web"], each.key) ? [each.key] : []
    content {
      target_group_arn = aws_lb_target_group.app[load_balancer.value].arn
      container_name   = load_balancer.value
      container_port   = local.services[load_balancer.value].port
    }
  }

  depends_on = [aws_lb_listener.https]
}
