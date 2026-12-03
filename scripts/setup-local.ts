import { resolve } from "node:path";
import { localEnvironment, localEnvPath, projectRoot } from "./local-env";

// Copy once. Never overwrite machine-local choices or existing service .env files.
if (!await Bun.file(localEnvPath).exists()) {
  await Bun.write(localEnvPath, Bun.file(resolve(projectRoot, ".env.local.example")));
  console.log("Created the shared root .env.local configuration");
}
const env = await localEnvironment();
const database = new URL(env.DATABASE_URL!);
if (database.hostname !== "127.0.0.1" || database.port !== "54329" || database.pathname !== "/perps_local_demo") {
  throw new Error("This setup command only migrates the dedicated local perps_local_demo database on 127.0.0.1:54329");
}

async function run(command: string[], cwd = projectRoot, capture = false) {
  const child = Bun.spawn(command, { cwd, env, stdin: "inherit", stdout: capture ? "pipe" : "inherit", stderr: "inherit" });
  const output = capture ? new Response(child.stdout as ReadableStream).text() : Promise.resolve("");
  if (await child.exited !== 0) throw new Error(`Local setup failed: ${command[0]}. Check Docker Desktop and the preceding error.`);
  return output;
}
const compose = ["docker", "compose", "-p", "perps-v1-local-test", "-f", "compose.local-test.yml"];
await run([...compose, "up", "-d", "--wait", "--wait-timeout", "60"]);
const exists = await run([...compose, "exec", "-T", "postgres", "psql", "-U", "perps_test", "-d", "postgres", "-tAc", "SELECT 1 FROM pg_database WHERE datname = 'perps_local_demo'"], projectRoot, true);
if (exists.trim() !== "1") await run([...compose, "exec", "-T", "postgres", "createdb", "-U", "perps_test", "perps_local_demo"]);
const backend = resolve(projectRoot, "backend");
await run(["node", "node_modules/prisma/build/index.js", "migrate", "deploy"], backend);
await run(["node", "node_modules/prisma/build/index.js", "generate"], backend);
console.log("Local state is ready. Existing orders and balances were preserved.");
console.log("Run bun run dev in engine, then backend, then frontend (separate terminals).");
