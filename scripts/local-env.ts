import { parseEnv } from "node:util";
import { resolve } from "node:path";

export const projectRoot = resolve(import.meta.dir, "..");
export const localEnvPath = resolve(projectRoot, ".env.local");

export async function localEnvironment() {
  const file = Bun.file(localEnvPath);
  if (!await file.exists()) throw new Error("Local configuration is missing. From the project root, run: bun scripts/setup-local.ts");
  const config = parseEnv(await file.text());
  for (const name of ["DATABASE_URL", "REDIS_URL", "ENGINE_QUEUE", "BACKEND_QUEUE_ID", "JWT_SECRET"]) {
    if (!config[name]) throw new Error(`${name} is missing from the root .env.local file`);
  }
  // Dev must never accidentally migrate or trade against service .env remotes.
  for (const name of ["DATABASE_URL", "REDIS_URL"]) {
    const url = new URL(config[name]!);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error(`${name} in .env.local must point to a local server`);
    if (url.searchParams.has("host") || url.searchParams.has("hostaddr")) throw new Error(`${name} must not override its local host through query parameters`);
  }
  return { ...process.env, ...config };
}
