// Testes usam um banco separado no mesmo Postgres do docker-compose.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_test";
process.env.LOG_LEVEL = "silent";
