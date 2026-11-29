// Testes usam um banco separado no mesmo Postgres do docker-compose.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_test";
// E um banco lógico separado do Redis (o 1): estado de circuito dos testes não vaza para o dev.
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/1";
process.env.LOG_LEVEL = "silent";
