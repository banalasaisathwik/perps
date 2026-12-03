import { getBalance } from "./getBalance";
import { add, sub } from "./decimal";

export function lockMargin(
  userId: string,
  margin: number
) {
  const balance = getBalance(userId);

  if (balance.available < margin) {
    throw new Error("insufficient balance");
  }

  balance.available = sub(balance.available, margin);
  balance.locked = add(balance.locked, margin);
}
