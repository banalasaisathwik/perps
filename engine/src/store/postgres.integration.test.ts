import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "pg";
import { createClient } from "redis";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { EngineCommandType, EngineResponse } from "../index";
import type { OrderRecord } from "./memory";

const database = process.env.PERPS_TEST_DATABASE_URL;
const redisUrl = process.env.PERPS_TEST_REDIS_URL;
// Never consume the repo's .env URLs, even when running from the engine folder.
if (database) {
  const url = new URL(database);
  if (url.hostname !== "127.0.0.1" || url.port !== "54329" || url.pathname !== "/perps_restart_test") throw new Error("Restart tests require loopback perps_restart_test on port 54329");
  if (!redisUrl || new URL(redisUrl).hostname !== "127.0.0.1" || new URL(redisUrl).port !== "63799") throw new Error("Restart tests require loopback Redis on port 63799");
}

describe.skipIf(!database)("PostgreSQL restart integration: real engine process and Redis", () => {
  let admin: Client;
  let redis: ReturnType<typeof createClient>;
  let schema: string, connectionString: string, queue: string;
  let worker: ReturnType<typeof Bun.spawn> | undefined;
  let backend: ReturnType<typeof Bun.spawn> | undefined;
  let workerLog: Promise<string> | undefined;
  let workerReady: Promise<void> | undefined;
  let workerOutput = "";
  const engineDir = resolve(import.meta.dir, "../..");
  const backendDir = resolve(engineDir, "../backend");
  const env = () => ({ ...process.env, DATABASE_URL: connectionString, REDIS_URL: redisUrl!, REDIS_STREAM_ENGINE_COMMANDS: queue, REDIS_STREAM_ENGINE_RESPONSES: `${queue}:responses`, REDIS_STREAM_MARK_PRICE: `${queue}:mark-price`, JWT_SECRET: "local-restart-test-only-secret", PORT: "31973" });

  beforeEach(async () => {
    schema = `perps_restart_${crypto.randomUUID().replaceAll("-", "")}`;
    queue = `${schema}:requests`;
    const url = new URL(database!);
    url.searchParams.set("options", `-c search_path=${schema}`);
    connectionString = url.toString();
    admin = new Client({ connectionString: database });
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`SET search_path TO "${schema}"`);
    const migrations = resolve(backendDir, "prisma/migrations");
    for (const dir of (await readdir(migrations, { withFileTypes: true })).filter(d => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      await admin.query(await readFile(resolve(migrations, dir.name, "migration.sql"), "utf8"));
    }
    redis = createClient({ url: redisUrl });
    redis.on("error", () => undefined);
    await redis.connect();
  }, 30000);
  async function stop() {
    if (worker) { worker.kill("SIGKILL"); await worker.exited; worker = undefined; }
  }
  afterEach(async () => {
    if (backend) { backend.kill("SIGKILL"); await backend.exited; backend = undefined; }
    await stop();
    await redis?.quit();
    if (admin) {
      if (!/^perps_restart_[a-f0-9]{32}$/.test(schema)) throw new Error("Unsafe test schema");
      // Prisma's existing auth models use public; remove only this run's users.
      await admin.query('DELETE FROM public."user" WHERE "username" IN ($1,$2)', [`${schema}_alice`, `${schema}_bob`]);
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  }, 30000);
  async function rpc(type: EngineCommandType, payload: Record<string, unknown>): Promise<any> {
    const correlationId = crypto.randomUUID(), responseQueue = `${queue}:${correlationId}`;
    await redis.xAdd(queue, "*", { data: JSON.stringify({ correlationId, responseQueue, type, payload }) });
    const responseStream = await redis.xRead([{ key: responseQueue, id: "0" }], { BLOCK: 8000 }) as Array<{
      messages: Array<{ message: Record<string, string> }>;
    }> | null;
    const raw = responseStream?.[0]?.messages[0]?.message.data;
    if (!raw) {
      await stop();
      throw new Error(`No engine response: ${await workerLog}`);
    }
    const response = JSON.parse(raw) as EngineResponse;
    expect(response.correlationId).toBe(correlationId);
    if (!response.ok) throw new Error(response.error);
    return response.data;
  }
  async function expectFailure(operation: Promise<unknown>, message: string) {
    let error: unknown;
    try { await operation; } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(message);
  }
  async function start() {
    workerOutput = "";
    worker = Bun.spawn([process.execPath, "src/index.ts"], { cwd: engineDir, env: env(), stdout: "pipe", stderr: "pipe" });
    let markReady!: () => void;
    workerReady = new Promise(resolve => { markReady = resolve; });
    const capture = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let output = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return output;
        const chunk = decoder.decode(value, { stream: true });
        output += chunk;
        workerOutput += chunk;
        if (workerOutput.includes("Engine ready on Redis streams")) markReady();
      }
    };
    workerLog = Promise.all([capture(worker.stdout as ReadableStream<Uint8Array>), capture(worker.stderr as ReadableStream<Uint8Array>)]).then(parts => parts.join("\n"));
    await Promise.race([
      workerReady,
      worker.exited.then(code => { throw new Error(`Engine exited before ready (${code}): ${workerOutput}`); }),
      Bun.sleep(6000).then(() => { throw new Error(`Engine did not become ready: ${workerOutput}`); }),
    ]);
    await Bun.sleep(100);
    await rpc("get_depth", { symbol: "BTCUSDC" });
  }
  const place = (userId: string, side: "long" | "short", qty: number, price: number | null = 90000.25): Promise<OrderRecord> => rpc("create_order", { userId, symbol: "BTCUSDC", side, type: price === null ? "market" : "limit", price, qty, leverage: 5 });
  const history = (userId: string): Promise<OrderRecord[]> => rpc("get_orders", { userId });
  const account = (userId: string) => rpc("get_user_balance", { userId });
  const book = () => rpc("get_depth", { symbol: "BTCUSDC" });
  const cancel = (userId: string, orderId: string) => rpc("cancel_order", { userId, orderId });
  const dbState = async () => {
    const result: Record<string, unknown> = {};
    for (const table of ["Order", "Fill", "Balance", "Position"]) result[table] = (await admin.query(`SELECT * FROM "${table}" ORDER BY 1`)).rows;
    return result;
  };

  test("kill/restart preserves balances, positions, fills, partial/open orders, FIFO and history", async () => {
    await start();
    const first = await place("alice", "short", .03);
    const buy = await place("bob", "long", .01);
    const second = await place("alice", "short", .01);
    const bid = await place("bob", "long", .005, 89990.125);
    expect(buy.status).toBe("filled");
    expect((await history("alice"))[1]!.status).toBe("partially_filled");
    const accounts = [await account("alice"), await account("bob")];
    expect(accounts[0].balance).toEqual({ available: 9819.9995, locked: 180.0005 });
    const histories = [await history("alice"), await history("bob")], depth = await book(), persisted = await dbState();
    expect(histories[0]![1]!.fills[0]!.fillId).toBe(buy.fills[0]!.fillId);
    await stop(); await start();
    expect([await account("alice"), await account("bob")]).toEqual(accounts);
    expect([await history("alice"), await history("bob")]).toEqual(histories);
    expect(await book()).toEqual(depth);
    expect(await dbState()).toEqual(persisted);
    const next = await place("carol", "long", .025);
    expect(next.fills.map(fill => [fill.sellOrderId, fill.qty])).toEqual([[first.orderId, .02], [second.orderId, .005]]);
    expect((await book()).asks).toEqual([{ price: 90000.25, qty: .005 }]);
    const aliceBeforeCancel = await account("alice");
    await cancel("alice", second.orderId);
    await cancel("alice", second.orderId);
    expect(await account("alice")).toEqual(aliceBeforeCancel);
    await cancel("bob", bid.orderId);
    const final = await dbState(), alice = await account("alice"), bob = await account("bob");
    await stop(); await start();
    expect(await dbState()).toEqual(final);
    expect(await account("alice")).toEqual(alice);
    expect(await account("bob")).toEqual(bob);
    expect(await book()).toEqual({ symbol: "BTCUSDC", asks: [], bids: [] });
    expect((await history("alice"))[0]!.status).toBe("cancelled");
    await expectFailure(rpc("get_order", { userId: "bob", orderId: first.orderId }), "Order not found");
    await expectFailure(cancel("bob", first.orderId), "Order not found");
    expect(await history("stranger")).toEqual([]);
  }, 30000);

  test("fill INSERT failure rolls back every database/cache change and survives restart", async () => {
    await start();
    const ask = await place("alice", "short", .02);
    const before = await dbState(), depth = await book();
    await admin.query(`CREATE FUNCTION reject_test_fill() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected fill failure'; END $$`);
    await admin.query('CREATE TRIGGER reject_test_fill BEFORE INSERT ON "Fill" FOR EACH ROW EXECUTE FUNCTION reject_test_fill()');
    await expectFailure(place("bob", "long", .01), "injected fill failure");
    expect(await dbState()).toEqual(before);
    expect(await book()).toEqual(depth);
    expect(await history("bob")).toEqual([]);
    expect((await history("alice"))[0]!.filledQty).toBe(0);
    await stop(); await start();
    expect(await dbState()).toEqual(before);
    await admin.query('DROP TRIGGER reject_test_fill ON "Fill"');
    const buy = await place("bob", "long", .01);
    expect(buy.fills[0]!.sellOrderId).toBe(ask.orderId);
    expect((await book()).asks[0].qty).toBe(.01);
  }, 30000);

  test("fractional BTC/decimal prices restore exactly; a failed counterparty cannot debit the buyer", async () => {
    await admin.query('INSERT INTO "Balance" ("userId","available","locked") VALUES ($1,0,0)', ["poor"]);
    await start();
    await place("poor", "short", .01);
    const before = await dbState();
    await expectFailure(place("bob", "long", .01), "balance not sufficient");
    expect(await dbState()).toEqual(before);
    await cancel("poor", (await history("poor"))[0]!.orderId);
    const ask = await place("alice", "short", .3, 100.12345678);
    await place("bob", "long", .1, 100.12345678);
    await stop(); await start();
    expect((await book()).asks).toEqual([{ price: 100.12345678, qty: .2 }]);
    await place("carol", "long", .2, 100.12345678);
    const order = (await history("alice")).find(order => order.orderId === ask.orderId)!;
    expect(order.status).toBe("filled");
    expect(order.filledQty).toBe(.3);
    expect(await book()).toEqual({ symbol: "BTCUSDC", asks: [], bids: [] });
    await place("alice", "short", .00000001, 90000.12345678);
    await place("bob", "long", .00000001, 90000.12345678);
    const tiny = (await history("alice"))[0]!;
    expect(tiny.fills[0]!.qty).toBe(.00000001);
    expect(tiny.fills[0]!.price).toBe(90000.12345678);
    const accountBefore = await account("alice");
    await stop(); await start();
    expect((await history("alice"))[0]).toEqual(tiny);
    expect(await account("alice")).toEqual(accountBefore);
    expect((await place("nobody", "long", .01, null)).status).toBe("cancelled");
  }, 30000);

  test("realized P&L and closed positions survive restart without another initial $10,000", async () => {
    await start();
    await place("alice", "short", .02, 100);
    await place("bob", "long", .02, 100);
    await stop(); await start();
    await place("carol", "long", .02, 110);
    await place("bob", "short", .02, 110);
    expect((await account("bob")).balance).toEqual({ available: 10000.2, locked: 0 });
    expect((await account("bob")).positions).toEqual([]);
    await place("dave", "short", .02, 90);
    await place("alice", "long", .02, 90);
    const alice = await account("alice"), bob = await account("bob");
    expect(alice.balance).toEqual({ available: 10000.2, locked: 0 });
    expect(alice.positions).toEqual([]);
    await stop(); await start();
    expect(await account("alice")).toEqual(alice);
    expect(await account("bob")).toEqual(bob);
    expect((await history("bob"))).toHaveLength(2);
  }, 30000);

  test("second writer is rejected; HTTP history requires auth and exceeds the old 15 browser IDs", async () => {
    await start();
    const second = Bun.spawn([process.execPath, "src/index.ts"], { cwd: engineDir, env: { ...env(), ENGINE_QUEUE: `${queue}:second` }, stdout: "pipe", stderr: "pipe" });
    const secondLog = new Response(second.stderr).text();
    expect(await second.exited).not.toBe(0);
    expect(await secondLog).toContain("Another paper-trading engine");
    backend = Bun.spawn([process.execPath, "src/index.ts"], { cwd: backendDir, env: env(), stdout: "pipe", stderr: "pipe" });
    const backendLog = Promise.all([new Response(backend.stdout as ReadableStream).text(), new Response(backend.stderr as ReadableStream).text()]).then(parts => parts.join("\n"));
    const origin = "http://127.0.0.1:31973";
    let ready = false;
    for (let i = 0; i < 300; i++) {
      try { if ((await fetch(`${origin}/health`)).ok) { ready = true; break; } } catch {}
      await Bun.sleep(50);
    }
    if (!ready) {
      backend.kill("SIGKILL"); await backend.exited; backend = undefined;
      throw new Error(`Local test API did not start: ${await backendLog}`);
    }
    expect((await fetch(`${origin}/orders`)).status).toBe(401);
    const signup = async (username: string) => {
      const response = await fetch(`${origin}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "test-password" }) });
      expect(response.status).toBe(201);
      const data = await response.json() as { userId: string; token: string };
      expect(typeof data.userId).toBe("string");
      return data;
    };
    const alice = await signup(`${schema}_alice`), bob = await signup(`${schema}_bob`);
    for (let i = 0; i < 16; i++) await place(alice.userId, "short", .001, 90000.25 + i);
    const historyRequest = (token: string) => fetch(`${origin}/orders`, { headers: { Authorization: `Bearer ${token}` } });
    const before = await (await historyRequest(alice.token)).json() as OrderRecord[];
    expect(before).toHaveLength(16);
    expect(await (await historyRequest(bob.token)).json()).toEqual([]);
    const forbidden = await fetch(`${origin}/order/${before[0]!.orderId}`, { headers: { Authorization: `Bearer ${bob.token}` } });
    expect(forbidden.ok).toBe(false);
    await stop(); await start();
    expect(await (await historyRequest(alice.token)).json()).toEqual(before);
  }, 30000);
});
