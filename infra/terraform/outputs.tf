output "app_url" {
  value = "https://${local.app_host}"
}

output "api_url" {
  value = "https://${local.api_host}"
}

output "cluster" {
  value = aws_ecs_cluster.main.name
}

output "migrate_task_definition" {
  value = aws_ecs_task_definition.migrate.arn
}

output "private_subnets" {
  value = join(",", aws_subnet.private[*].id)
}

output "tasks_security_group" {
  value = aws_security_group.tasks.id
}

output "ecr_registry" {
  value = split("/", aws_ecr_repository.app["api"].repository_url)[0]
}

output "deploy_role_arn" {
  value = aws_iam_role.deploy.arn
}
