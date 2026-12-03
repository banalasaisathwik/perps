import { createClient } from "redis";
import type { EngineCommandType, EngineRequest, EngineResponse } from "../types/engine";
import { resolveEngineResponse, waitForEngineResponse } from "../store/pendingResolve";

const publisher = createClient({ url: process.env.REDIS_URL }).on("error", () => console.log("publisher redis error"))
const subscriber = createClient({ url: process.env.REDIS_URL }).on("error", () => console.log("subscriber redis error"))

// Isolate the durable V1 engine from the previous in-memory service during a
// rolling Render deploy; both still use the existing Redis Streams protocol.
const engineStream = process.env.REDIS_STREAM_ENGINE_COMMANDS ?? "perps:v1:engine:commands"
const responseStream = process.env.REDIS_STREAM_ENGINE_RESPONSES ?? "perps:v1:engine:responses"

export async function connectRedis() {
  await Promise.all([publisher.connect(), subscriber.connect()])
}

export async function sendToEngine(type: EngineCommandType, payload: Record<string, unknown>,
): Promise<EngineResponse> {

  const correlationId = crypto.randomUUID()
  const responsePromise = waitForEngineResponse(correlationId, Number(process.env.ENGINE_TIMEOUT_MS ?? 30000));
  // Avoid detached rejection if the LPUSH itself fails or takes too long.
  void responsePromise.catch(() => undefined);

  const message: EngineRequest = {
    correlationId,
    responseQueue: responseStream,
    type,
    payload,
  }

  await publisher.xAdd(engineStream, "*", { data: JSON.stringify(message) })
  return responsePromise
}


export async function listenForEngineResponse() {
  let lastId = "$"
  for (;;) {
    const streams = await subscriber.xRead([{ key: responseStream, id: lastId }], { COUNT: 10, BLOCK: 2000 }) as unknown as Array<{
      name: string;
      messages: Array<{ id: string; message: Record<string, string> }>;
    }> | null
    if (!streams) continue

    for (const stream of streams) {
      for (const entry of stream.messages) {
        lastId = entry.id
        try {
          if (entry.message.data) resolveEngineResponse(JSON.parse(entry.message.data) as EngineResponse)
        } catch (error) {
          console.error("Invalid engine response", error)
        }
      }
    }
  }
}
