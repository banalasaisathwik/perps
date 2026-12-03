import { fileURLToPath } from "node:url";

const backendDir = fileURLToPath(new URL("../backend/", import.meta.url));
const engineDir = fileURLToPath(new URL("../engine/", import.meta.url));

const migration = Bun.spawn(["bun", "x", "prisma", "migrate", "deploy"], {
  cwd: backendDir,
  env: process.env,
  stdout: "inherit",
  stderr: "inherit",
});
const migrationExit = await migration.exited;
if (migrationExit !== 0) {
  throw new Error(`Prisma migration failed with exit code ${migrationExit}`);
}

const children = [
  Bun.spawn(["bun", "run", "src/index.ts"], {
    cwd: backendDir,
    env: process.env,
    stdout: "inherit",
    stderr: "inherit",
  }),
  Bun.spawn(["bun", "run", "src/index.ts"], {
    cwd: engineDir,
    env: process.env,
    stdout: "inherit",
    stderr: "inherit",
  }),
];

let stopping = false;
const stopChildren = () => {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // The child may have exited between the signal and this cleanup.
    }
  }
};

process.on("SIGINT", stopChildren);
process.on("SIGTERM", stopChildren);

const firstExit = await Promise.race(children.map((child) => child.exited));
stopChildren();
await Promise.all(children.map((child) => child.exited));
process.exitCode = firstExit;
