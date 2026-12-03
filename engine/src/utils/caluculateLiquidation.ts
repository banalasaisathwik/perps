import type { Postion } from "../store/memory";
import { add, sub, div } from "./decimal";

export function caluculateLiquidation(position: Postion): number {
  const marginPerQty = div(position.margin, position.qty);

  return position.side === "long"
    ? sub(position.averagePrice, marginPerQty)
    : add(position.averagePrice, marginPerQty);
}
