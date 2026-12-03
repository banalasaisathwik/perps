import { resolve } from "node:path";
import { localEnvironment, projectRoot } from "./local-env";

const service = process.argv[2];
if (service !== "backend" && service !== "engine") throw new Error("Choose backend or engine");
const env = await localEnvironment();
const database = new URL(env.DATABASE_URL!), redis = new URL(env.REDIS_URL!);
console.log(`[local dev] ${service}: PostgreSQL ${database.hostname}:${database.port}${database.pathname}; Redis ${redis.hostname}:${redis.port}; queue ${env.ENGINE_QUEUE}`);

// Set a shared environment explicitly; dotenv inside each app cannot replace it
// with unrelated remote values from an older service-specific .env file.
const child = Bun.spawn([process.execPath, "--no-env-file", "--watch", "src/index.ts"], {
  cwd: resolve(projectRoot, service), env, stdin: "inherit", stdout: "inherit", stderr: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
process.exit(await child.exited);
