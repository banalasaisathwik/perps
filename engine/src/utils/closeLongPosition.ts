import {
  POSITIONS,
  type OrderRecord
} from "../store/memory";

import { unlockMargin } from "./unlockMargin";
import { getBalance } from "./getBalance";
import { add, sub, mul, div } from "./decimal";

export function closeLongPosition(
  order: OrderRecord,
  fillPrice: number,
  qty: number
): number {

  const positions =
    POSITIONS.get(order.userId);

  if (!positions) {
    return 0;
  }

  const longPosition =
    positions.find(
      p =>
        p.symbol === order.symbol &&
        p.side === "long"
    );

  if (!longPosition) {
    return 0;
  }

  const qtyToClose =
    Math.min(
      qty,
      longPosition.qty
    );

  const ratio =
    div(qtyToClose, longPosition.qty);

  const marginToUnlock =
    mul(longPosition.margin, ratio);

  const pnl =
    mul(sub(fillPrice, longPosition.averagePrice), qtyToClose);

  unlockMargin(
    order.userId,
    marginToUnlock
  );

  const balance = getBalance(order.userId);
  balance.available = add(balance.available, pnl);

  longPosition.qty = sub(longPosition.qty, qtyToClose);

  longPosition.margin = sub(longPosition.margin, marginToUnlock);

  if (
    longPosition.qty === 0
  ) {

    positions.splice(
      positions.indexOf(
        longPosition
      ),
      1
    );
  }

  return qtyToClose;
}
