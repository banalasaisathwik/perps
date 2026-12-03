import type { OrderRequest } from "..";
import { ORDERBOOKS, ORDERS } from "../store/memory";
import { cancelOrderPayload } from "../zodValidations/validations";

export function cancelOrder(message : OrderRequest){
    const parsedPayload = cancelOrderPayload.safeParse(message.payload)
    if(!parsedPayload.success){
        throw new Error("Cancel Order Payload structure issue")
    }

    const {userId,orderId} = parsedPayload.data
    const order = ORDERS.get(orderId)

    if(!order || order.userId !== userId){
        throw new Error("Order not found")
    }

    if(order.type !== "limit" || order.status === "filled" || order.status === "cancelled"){
        return order
    }

    const orderbook = ORDERBOOKS.get(order.symbol)
    const bookSide = order.side === "long" ? orderbook?.bids : orderbook?.asks
    const ordersAtPrice = bookSide?.get(order.price!)
    const restingOrder = ordersAtPrice?.find((o)=>o.orderId === order.orderId)

    if(!restingOrder){
        return order
    }

    // V1 only locks margin for executed positions, never for resting orders.
    // Cancelling an unfilled remainder must not release that position margin.
    order.status = "cancelled"

    const newOrdersAtPrice = ordersAtPrice?.filter((o)=>o.orderId !== order.orderId) ?? []
    if(newOrdersAtPrice.length === 0){
        bookSide?.delete(order.price!)
    }else{
        bookSide?.set(order.price!,newOrdersAtPrice)
    }

    return order
}
