import {
  FILLS,
  ORDERS,
  type Fill,
  type OrderRecord,
  type RestingOrder,
} from "../store/memory";

import { processUserTrade } from "./processUserTrade";
import { add } from "./decimal";

export function createFill(
  incomingOrder: OrderRecord,
  restingOrder: RestingOrder,
  qty: number,
  price: number,
){
    const restingOrderRecord = ORDERS.get(restingOrder.orderId);

  if (!restingOrderRecord) {
    throw new Error("resting order not found");
  }

  const buyOrder = incomingOrder.side === "long" ? incomingOrder : restingOrderRecord
  // The incoming short is the seller; otherwise the resting ask is the seller.
  // The previous expression incorrectly treated a matching buy as both sides,
  // double-counting the incoming fill while leaving the resting sell unchanged.
  const sellOrder = incomingOrder.side === "short" ? incomingOrder : restingOrderRecord

  processUserTrade(buyOrder,qty,price)
  processUserTrade(sellOrder,qty,price)

    const fill: Fill = {
    fillId: crypto.randomUUID(),
    symbol: incomingOrder.symbol,
    price,
    qty,
    buyOrderId: buyOrder.orderId,
    sellOrderId: sellOrder.orderId,
    createdAt: Date.now(),
  };

  FILLS.push(fill)
  buyOrder.fills.push(fill)
  sellOrder.fills.push(fill)

  buyOrder.filledQty = add(buyOrder.filledQty, qty)
  sellOrder.filledQty = add(sellOrder.filledQty, qty)

  buyOrder.status = buyOrder.filledQty === buyOrder.qty ? "filled" : "partially_filled"
  sellOrder.status = sellOrder.filledQty === sellOrder.qty ? "filled" : "partially_filled"
  
  restingOrder.status = restingOrderRecord.status;

}
