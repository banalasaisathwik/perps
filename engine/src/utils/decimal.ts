import Decimal from "decimal.js";

Decimal.set({ precision: 40 });

// Keep the V1 numeric JSON contract, while avoiding binary arithmetic residue
// in fractional fills, remaining quantities, margins and prices.
export const add = (a: number, b: number) => new Decimal(a).plus(b).toNumber();
export const sub = (a: number, b: number) => new Decimal(a).minus(b).toNumber();
export const mul = (a: number, b: number) => new Decimal(a).times(b).toNumber();
export const div = (a: number, b: number) => new Decimal(a).dividedBy(b).toNumber();
