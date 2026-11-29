import { join } from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@cotaseg/contracts"],
  // Imagem enxuta: só o servidor e as dependências rastreadas, a partir da raiz do monorepo.
  output: "standalone",
  outputFileTracingRoot: join(__dirname, "../.."),
};
export default config;
