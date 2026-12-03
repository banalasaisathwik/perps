import "dotenv/config";
import { createClient } from "redis";
import { PersistentEngine } from "./store/postgres";

export type EngineCommandType =
  | "create_order"
  | "get_depth"
  | "get_user_balance"
  | "get_order"
  | "get_orders"
  | "get_open_orders"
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

// Use a separate stream namespace while old in-memory Render instances drain.
const engineStream = process.env.REDIS_STREAM_ENGINE_COMMANDS ?? "perps:v1:engine:commands";
const markPriceStream = process.env.REDIS_STREAM_MARK_PRICE ?? "perps:v1:market:mark-price";
const lastIds = new Map<string, string>([[engineStream, "$"], [markPriceStream, "$"]]);

async function sendResponse(responseQueue: string, response: EngineResponse): Promise<void> {
  await responseClient.xAdd(responseQueue, "*", { data: JSON.stringify(response) });
}

console.log(`Engine connecting to Redis streams: ${engineStream}, ${markPriceStream}`);

type RedisXReadResponse = Array<{
  name: string;
  messages: Array<{ id: string; message: Record<string, string> }>;
}>;

let loggedReady = false;
for (;;) {
  const read = brokerClient.xRead(
    [
      { key: engineStream, id: lastIds.get(engineStream) ?? "$" },
      { key: markPriceStream, id: lastIds.get(markPriceStream) ?? "$" },
    ],
    { COUNT: 1, BLOCK: 2000 },
  );
  if (!loggedReady) {
    console.log("Engine ready on Redis streams");
    loggedReady = true;
  }
  const streams = await read as unknown as RedisXReadResponse | null;
  if (!streams) continue;

  for (const stream of streams) {
    for (const entry of stream.messages) {
      lastIds.set(stream.name, entry.id);
      if (!entry.message.data) continue;

      let message: BrokerMessage;
      try {
        message = JSON.parse(entry.message.data) as BrokerMessage;
      } catch {
        console.error("Skipping invalid broker message");
        continue;
      }

      if (message.type === "mark_price") {
        // V1 manual matching intentionally ignores market prices and liquidation.
        continue;
      }

      try {
        const data = await engine.execute(message);
        await sendResponse(message.responseQueue, { correlationId: message.correlationId, ok: true, data });
      } catch (error) {
        await sendResponse(message.responseQueue, {
          correlationId: message.correlationId,
          ok: false,
          error: error instanceof Error ? error.message : "engine_error",
        });
      }
    }
  }
}
