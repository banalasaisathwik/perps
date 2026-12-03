import { Client } from "pg";
import { BALANCES, FILLS, ORDERBOOKS, ORDERS, POSITIONS, type Fill, type OrderRecord, type Postion, type Side, type OrderStatus } from "./memory";
import { createOrder } from "../handler/createOrder";
import { cancelOrder } from "../handler/cancelOrder";
import { getOrder } from "../handler/getOrder";
import { getDepth } from "../handler/getDepth";
import { getUserBalances } from "../handler/getUserBalances";
import { getBalance } from "../utils/getBalance";
import { createOrderPayload, getOpenOrdersPayload, getUserBalancesPayload } from "../zodValidations/validations";
import { sub } from "../utils/decimal";
import type { OrderRequest } from "../index";

const snapshot = () => structuredClone({ balances: BALANCES, orders: ORDERS, books: ORDERBOOKS, positions: POSITIONS, fills: FILLS });
type Snapshot = ReturnType<typeof snapshot>;
function restore(state: Snapshot) {
  for (const [target, source] of [[BALANCES, state.balances], [ORDERS, state.orders], [ORDERBOOKS, state.books], [POSITIONS, state.positions]] as const) {
    target.clear();
    for (const [key, value] of source) (target as Map<string, unknown>).set(key, value);
  }
  FILLS.splice(0, FILLS.length, ...state.fills);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const statusToDb: Record<OrderStatus, string> = { open: "OPEN", partially_filled: "PARTICALLY_FILLED", filled: "FILLED", cancelled: "CANCELLED" };
const statusFromDb: Record<string, OrderStatus> = { OPEN: "open", PARTICALLY_FILLED: "partially_filled", FILLED: "filled", CANCELLED: "cancelled" };
type Row = Record<string, any>;
function orderFromRow(row: Row, fills: Fill[]): OrderRecord {
  return { orderId: row.id, userId: row.userId, side: row.side.toLowerCase(), type: row.type.toLowerCase(), symbol: row.symbol, price: row.price === null ? null : Number(row.price), qty: Number(row.qty), leverage: Number(row.leverage), filledQty: Number(row.filledQty), status: statusFromDb[row.status]!, createdAt: new Date(row.createdAt).getTime(), fills: fills.filter(f => f.buyOrderId === row.id || f.sellOrderId === row.id) };
}
function fillFromRow(row: Row): Fill {
  return { fillId: row.fillId, symbol: row.symbol, price: Number(row.price), qty: Number(row.qty), buyOrderId: row.buyOrderId, sellOrderId: row.sellOrderId, createdAt: Number(row.createdAt) };
}

/** One writer owns the V1 cache. PostgreSQL is authoritative; success is sent only
 * after COMMIT. A lost DB connection poisons this instance until a full restart. */
export class PersistentEngine {
  private client: Client;
  private failed = false;
  private pending: Promise<unknown> = Promise.resolve();

  private constructor(connectionString: string) {
    this.client = new Client({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
    this.client.on("error", () => { this.failed = true; });
  }

  static async open(connectionString: string) {
    if (!connectionString) throw new Error("DATABASE_URL is required; refusing volatile trading state");
    const engine = new PersistentEngine(connectionString);
    try {
      await engine.client.connect();
      const lock = await engine.client.query('SELECT pg_try_advisory_lock(1885696624, 1) AS acquired');
      if (!lock.rows[0].acquired) throw new Error("Another paper-trading engine already owns this database");
      await engine.load();
      return engine;
    } catch (error) { await engine.client.end(); throw error; }
  }

  private async load() {
    const balances = await this.client.query('SELECT * FROM "Balance"');
    const orders = await this.client.query('SELECT * FROM "Order" ORDER BY "sequence"');
    const fills = await this.client.query('SELECT * FROM "Fill" ORDER BY "sequence"');
    const positions = await this.client.query('SELECT * FROM "Position" ORDER BY "userId", "symbol", "side"');
    const state: Snapshot = { balances: new Map(), orders: new Map(), books: new Map(), positions: new Map(), fills: fills.rows.map(fillFromRow) };
    for (const row of balances.rows) state.balances.set(row.userId, { available: Number(row.available), locked: Number(row.locked) });
    for (const row of orders.rows) {
      const order = orderFromRow(row, state.fills);
      // Never silently grant another $10,000 to legacy traders with missing state.
      if (!state.balances.has(order.userId)) throw new Error("Persisted orders have no balance; recover legacy Map state before starting the engine");
      state.orders.set(order.orderId, order);
      if (order.type !== "limit" || !["open", "partially_filled"].includes(order.status)) continue;
      const remaining = sub(order.qty, order.filledQty);
      if (remaining <= 0 || order.price === null) throw new Error("Invalid outstanding persisted order");
      if (!state.books.has(order.symbol)) state.books.set(order.symbol, { bids: new Map(), asks: new Map() });
      const side = order.side === "long" ? state.books.get(order.symbol)!.bids : state.books.get(order.symbol)!.asks;
      if (!side.has(order.price)) side.set(order.price, []);
      side.get(order.price)!.push({ orderId: order.orderId, userId: order.userId, side: order.side, type: "limit", symbol: order.symbol, price: order.price, remainQty: remaining, status: order.status, createdAt: order.createdAt });
    }
    for (const row of positions.rows) {
      if (!state.balances.has(row.userId)) throw new Error("Persisted position has no balance");
      const position: Postion = { orderId: row.orderId, symbol: row.symbol, side: row.side.toLowerCase() as Side, qty: Number(row.qty), margin: Number(row.margin), leverage: Number(row.leverage), liquidationPrice: Number(row.liquidationPrice), pnL: row.pnL === null ? null : Number(row.pnL), averagePrice: Number(row.averagePrice) };
      if (!state.positions.has(row.userId)) state.positions.set(row.userId, []);
      state.positions.get(row.userId)!.push(position);
    }
    restore(state);
  }

  execute(message: OrderRequest): Promise<unknown> {
    // Also serialize direct callers/tests; the broker loop already awaits calls.
    const result = this.pending.then(() => this.run(message));
    this.pending = result.catch(() => undefined);
    return result;
  }

  private async run(message: OrderRequest): Promise<unknown> {
    if (this.failed) throw new Error("Database connection lost; restart engine to restore durable state");
    const before = snapshot();
    let committing = false;
    await this.client.query("BEGIN");
    try {
      let data: unknown;
      switch (message.type) {
        case "create_order": {
          // Validation precedes initializing a brand-new paper balance.
          const payload = createOrderPayload.parse(message.payload);
          getBalance(payload.userId);
          data = createOrder(message);
          break;
        }
        case "cancel_order": data = cancelOrder(message); break;
        case "get_order": data = getOrder(message); break;
        case "get_depth": data = getDepth(message); break;
        case "get_user_balance": data = getUserBalances(message); break;
        case "get_orders": {
          const { userId } = getUserBalancesPayload.parse(message.payload);
          // History comes from PostgreSQL, including after clearing browser storage.
          const rows = await this.client.query('SELECT * FROM "Order" WHERE "userId" = $1 ORDER BY "sequence" DESC', [userId]);
          const fills = await this.client.query('SELECT f.* FROM "Fill" f WHERE f."buyOrderId" IN (SELECT "id" FROM "Order" WHERE "userId"=$1) OR f."sellOrderId" IN (SELECT "id" FROM "Order" WHERE "userId"=$1) ORDER BY f."sequence"', [userId]);
          data = rows.rows.map(row => orderFromRow(row, fills.rows.map(fillFromRow)));
          break;
        }
        case "get_open_orders": {
          const { userId, symbol } = getOpenOrdersPayload.parse(message.payload);
          const rows = await this.client.query(
            'SELECT * FROM "Order" WHERE "userId"=$1 AND "status" IN (\'OPEN\', \'PARTIALLY_FILLED\') AND ($2::text IS NULL OR "symbol"=$2) ORDER BY "sequence" DESC',
            [userId, symbol ?? null],
          );
          const fills = await this.client.query(
            'SELECT f.* FROM "Fill" f WHERE f."buyOrderId" IN (SELECT "id" FROM "Order" WHERE "userId"=$1) OR f."sellOrderId" IN (SELECT "id" FROM "Order" WHERE "userId"=$1) ORDER BY f."sequence"',
            [userId],
          );
          data = rows.rows.map(row => orderFromRow(row, fills.rows.map(fillFromRow)));
          break;
        }
        default: throw new Error("unknown engine command");
      }
      await this.saveChanges(before);
      committing = true;
      await this.client.query("COMMIT");
      return data;
    } catch (error) {
      // A COMMIT connection failure has an ambiguous outcome. Refuse subsequent
      // commands rather than retry a trade that might already be committed.
      if (committing) this.failed = true;
      try { await this.client.query("ROLLBACK"); } catch { this.failed = true; }
      restore(before);
      throw error;
    }
  }

  private async saveChanges(before: Snapshot) {
    for (const [userId, balance] of BALANCES) {
      if (same(before.balances.get(userId), balance)) continue;
      await this.client.query('INSERT INTO "Balance" ("userId","available","locked") VALUES ($1,$2,$3) ON CONFLICT ("userId") DO UPDATE SET "available"=EXCLUDED."available", "locked"=EXCLUDED."locked"', [userId, balance.available, balance.locked]);
    }
    for (const [id, order] of ORDERS) {
      if (same(before.orders.get(id), order)) continue;
      await this.client.query('INSERT INTO "Order" ("id","userId","side","type","symbol","price","qty","leverage","filledQty","status","createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT ("id") DO UPDATE SET "filledQty"=EXCLUDED."filledQty", "status"=EXCLUDED."status"', [id, order.userId, order.side.toUpperCase(), order.type.toUpperCase(), order.symbol, order.price, order.qty, order.leverage, order.filledQty, statusToDb[order.status], new Date(order.createdAt)]);
    }
    for (const fill of FILLS.slice(before.fills.length)) {
      await this.client.query('INSERT INTO "Fill" ("id","fillId","symbol","price","qty","buyOrderId","sellOrderId","createdAt") VALUES ($1,$1,$2,$3,$4,$5,$6,$7)', [fill.fillId, fill.symbol, fill.price, fill.qty, fill.buyOrderId, fill.sellOrderId, fill.createdAt]);
    }
    for (const userId of new Set([...before.positions.keys(), ...POSITIONS.keys()])) {
      const previous = before.positions.get(userId) ?? [], next = POSITIONS.get(userId) ?? [];
      if (same(previous, next)) continue;
      for (const old of previous) {
        if (!next.some(p => p.symbol === old.symbol && p.side === old.side)) await this.client.query('DELETE FROM "Position" WHERE "userId"=$1 AND "symbol"=$2 AND "side"=$3', [userId, old.symbol, old.side.toUpperCase()]);
      }
      for (const p of next) {
        await this.client.query('INSERT INTO "Position" ("userId","symbol","side","orderId","qty","margin","leverage","liquidationPrice","pnL","averagePrice") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT ("userId","symbol","side") DO UPDATE SET "orderId"=EXCLUDED."orderId", "qty"=EXCLUDED."qty", "margin"=EXCLUDED."margin", "leverage"=EXCLUDED."leverage", "liquidationPrice"=EXCLUDED."liquidationPrice", "pnL"=EXCLUDED."pnL", "averagePrice"=EXCLUDED."averagePrice"', [userId, p.symbol, p.side.toUpperCase(), p.orderId, p.qty, p.margin, p.leverage, p.liquidationPrice, p.pnL, p.averagePrice]);
      }
    }
  }

  async close() { await this.pending; this.failed = true; await this.client.end(); }
}
