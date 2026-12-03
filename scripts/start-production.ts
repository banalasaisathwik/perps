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

const engine = Bun.spawn(["bun", "run", "src/index.ts"], {
  cwd: engineDir,
  env: process.env,
  stdout: "pipe",
  stderr: "inherit",
});

let engineOutput = "";
let resolveReady!: () => void;
const engineReady = new Promise<void>((resolve) => { resolveReady = resolve; });
const engineOutputTask = (async () => {
  const reader = engine.stdout.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const chunk = decoder.decode(value, { stream: true });
    engineOutput += chunk;
    process.stdout.write(chunk);
    if (engineOutput.includes("Engine ready on Redis streams")) resolveReady();
  }
})();

const engineExitBeforeReady = engine.exited.then((code) => {
  throw new Error(`Engine exited before ready (${code})`);
});
await Promise.race([engineReady, engineExitBeforeReady]);
await Bun.sleep(100);

const backend = Bun.spawn(["bun", "run", "src/index.ts"], {
  cwd: backendDir,
  env: process.env,
  stdout: "inherit",
  stderr: "inherit",
});
const children = [engine, backend];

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
await engineOutputTask;
process.exitCode = firstExit;
