import { BALANCES, POSITIONS, type OrderRecord } from "../store/memory";

import { unlockMargin } from "./unlockMargin";
import { getBalance } from "./getBalance";
import { add, sub, mul, div } from "./decimal";

export function closeShortPosition(
  order: OrderRecord,
  fillPrice: number,
  qty: number,
): number {
  const positions = POSITIONS.get(order.userId);

  if (!positions) {
    return 0;
  }

  const shortPosition = positions.find(
    (p) => p.side === "short" && p.symbol === order.symbol,
  )

  if(!shortPosition){
    return 0
  }

  const shortPosQty = shortPosition.qty

  const qtyToClose = Math.min(shortPosQty,qty)

  const marginPerQty = div(shortPosition.margin, shortPosition.qty)

  const marginToRelease = mul(marginPerQty, qtyToClose)

  const pnl = mul(sub(shortPosition.averagePrice, fillPrice), qtyToClose)

  unlockMargin(order.userId,marginToRelease)
  const balance = getBalance(order.userId)
  balance.available = add(balance.available, pnl)

  shortPosition.qty = sub(shortPosition.qty, qtyToClose)
  shortPosition.margin = sub(shortPosition.margin, marginToRelease)

  if(shortPosition.qty === 0){
    positions.splice(positions.indexOf(shortPosition),1)
  }
  
  return qtyToClose

}
