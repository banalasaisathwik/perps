import { BALANCES } from "../store/memory";
import { getBalance } from "./getBalance";
import { add, sub } from "./decimal";

export function unlockMargin(userId : string,margin : number){
    const balance = getBalance(userId)
    if(margin <= 0){
        return
    }
    const amountToUnlock = Math.min(balance.locked,margin)

    balance.locked = sub(balance.locked, amountToUnlock)
    balance.available = add(balance.available, amountToUnlock)

    BALANCES.set(userId,balance)
}
