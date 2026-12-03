import type { OrderRecord } from "../store/memory";
import { openPosition } from "./openPosition";
import { getBalance } from "./getBalance";
import { lockMargin } from "./lockMargin";
import { closeShortPosition } from "./closeShortPostion";
import { closeLongPosition } from "./closeLongPosition";
import { sub, mul, div } from "./decimal";

export function processUserTrade(
  order: OrderRecord,
  qty: number,
  fillPrice: number,
) {

  let closedQty = 0
  if(order.side === "long"){
    closedQty = closeShortPosition(order,fillPrice,qty)
  }
  else{
    closedQty = closeLongPosition(order,fillPrice,qty)
  }

  const toOpenQty = sub(qty, closedQty)

  if (toOpenQty === 0) return;

  const avaBalance = getBalance(order.userId).available

  const marginNeeded = div(mul(toOpenQty, fillPrice), order.leverage)

  if(avaBalance < marginNeeded){
    throw new Error("balance not sufficient")
  }

  lockMargin(order.userId,marginNeeded)
  openPosition(order,toOpenQty,marginNeeded,fillPrice)
  
}
