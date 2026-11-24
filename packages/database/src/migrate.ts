import { databaseUrl } from "./index";

/** Entrada da imagem `migrate`: aplica as migrations pendentes e, com SEED=true, o seed. */
const url = databaseUrl();
if (!url) {
  console.error("defina DATABASE_URL ou DB_HOST/DB_PASSWORD");
  process.exit(1);
}
const env = { ...process.env, DATABASE_URL: url };
const run = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { env, stdout: "inherit", stderr: "inherit", cwd: `${import.meta.dir}/..` });
  if (r.exitCode !== 0) process.exit(r.exitCode ?? 1);
};
run(["bunx", "prisma", "migrate", "deploy"]);
if (process.env.SEED === "true") run(["bun", "src/seed.ts"]);
