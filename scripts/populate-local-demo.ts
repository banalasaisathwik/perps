// One-time, explicitly requested local paper-trading activity. No background bot.
import { localEnvironment, projectRoot } from "./local-env";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const env = await localEnvironment();
const url = new URL(env.DATABASE_URL!);
if (url.hostname !== "127.0.0.1" || url.port !== "54329" || url.pathname !== "/perps_local_demo") throw new Error("Local demo only");
const require = createRequire(resolve(projectRoot, "engine/package.json"));
const db = new (require("pg").Client)({ connectionString: env.DATABASE_URL });
await db.connect();
const base = "http://127.0.0.1:3000";
async function api(path: string, token?: string, data?: unknown) {
  const response = await fetch(base + path, { method: data ? "POST" : "GET", headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { "Content-Type": "application/json" } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(15000) });
  const result = await response.json() as any;
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(result)}`);
  return result;
}
try {
  const suffix = Date.now().toString(36);
  const users = [];
  for (const name of ["atlas", "nova", "cedar", "orbit"]) {
    const username = `demo_${name}_${suffix}`;
    const session = await api("/signup", undefined, { username, password: "PaperDemo2026!" });
    // Confirm the running API created the account in the intended local database.
    const found = await db.query('SELECT id FROM "user" WHERE id=$1', [session.userId]);
    if (!found.rowCount) throw new Error("API does not use the local demo database");
    users.push({ ...session, username });
  }
  const place = (index: number, side: string, price: number, qty: number) => api("/create-order", users[index].token, { symbol: "BTCUSDC", side, type: "limit", price, qty, leverage: 5 });
  const depth = await api("/depth/BTCUSDC");
  const bestAsk = depth.asks[0]?.price ?? 90000.25;
  // Execute real trades against available asks, then add distributed resting depth.
  if (!depth.asks.length) await place(0, "short", bestAsk, .012);
  const trades = [await place(1, "long", bestAsk, .004), await place(2, "long", bestAsk, .003)];
  const current = await api("/depth/BTCUSDC");
  const bidTop = current.bids[0]?.price ?? bestAsk - 10;
  const askTop = current.asks[0]?.price ?? bestAsk;
  for (let i = 0; i < 12; i++) {
    await place(i % 4, "long", Number((bidTop - (i + 1) * 10).toFixed(2)), Number((.008 + i * .002).toFixed(3)));
    await place((i + 2) % 4, "short", Number((askTop + (i + 1) * 10).toFixed(2)), Number((.009 + i * .002).toFixed(3)));
  }
  const final = await api("/depth/BTCUSDC");
  console.log(JSON.stringify({ users: users.map(u => u.username), password: "PaperDemo2026!", matchedOrders: trades.map(t => ({ status: t.status, filledQty: t.filledQty, fills: t.fills.length })), bidLevels: final.bids.length, askLevels: final.asks.length, restingOrdersAdded: 24 }, null, 2));
} finally { await db.end(); }
