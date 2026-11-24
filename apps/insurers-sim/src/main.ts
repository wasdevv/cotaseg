import { createSim } from "./app";

const port = Number(process.env.SIM_PORT ?? 4100);
createSim().listen(port);
console.log(`insurers-sim em http://localhost:${port}`);
