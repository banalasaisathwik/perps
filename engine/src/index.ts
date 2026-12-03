import "dotenv/config";
import { createClient } from "redis";
import { PersistentEngine } from "./store/postgres";

export type EngineCommandType =
  | "create_order"
  | "get_depth"
  | "get_user_balance"
  | "get_order"
  | "get_orders"
  | "cancel_order";

export interface OrderRequest {
  correlationId: string;
  responseQueue: string;
  type: EngineCommandType;
  payload: Record<string, unknown>;
}

export interface MarkPriceEvent {
  type: "mark_price";
  symbol: string;
  latestPrice: number;
}

export type BrokerMessage = OrderRequest | MarkPriceEvent 

export interface EngineResponse {
  correlationId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

const brokerClient = createClient({ url: process.env.REDIS_URL }).on("error", (error) => {
  console.error("Redis broker client error", error);
});

const responseClient = createClient({ url: process.env.REDIS_URL }).on("error", (error) => {
  console.error("Redis response client error", error);
});

// Restore durable state before accepting commands; reject a second DB writer.
const engine = await PersistentEngine.open(process.env.DATABASE_URL ?? "");
await Promise.all([brokerClient.connect(), responseClient.connect()]);

const engineQueue = process.env.ENGINE_QUEUE ?? "backend-engine-queue";

async function sendResponse(responseQueue: string, response: EngineResponse): Promise<void> {
  await responseClient.lPush(responseQueue, JSON.stringify(response));
}

console.log(`Engine listening on Redis queue: ${engineQueue}`);

for (;;) {
  const item = await brokerClient.brPop(engineQueue, 0);
  if (!item) continue;

  let message: BrokerMessage;

  try {
    message = JSON.parse(item.element) as BrokerMessage;
  } catch {
    console.error("Skipping invalid broker message");
    continue;
  }

  if (message.type === "mark_price") {
    // V1 manual matching intentionally does not execute automatic liquidation.
    // The historical liquidation module imports deleted helpers and has not
    // been validated. Ignore market-price events in this paper-trading demo.
    continue;
  }

  try {
    const data = await engine.execute(message);

    await sendResponse(message.responseQueue, {
      correlationId: message.correlationId,
      ok: true,
      data,
    });
  } catch (error) {
    await sendResponse(message.responseQueue, {
      correlationId: message.correlationId,
      ok: false,
      error: error instanceof Error ? error.message : "engine_error",
    });
  }
}
