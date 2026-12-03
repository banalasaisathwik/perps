-- Widen existing fields in place: order IDs, fill IDs and status values survive.
ALTER TABLE "Order"
  ALTER COLUMN "price" TYPE DECIMAL(38,18),
  ALTER COLUMN "qty" TYPE DECIMAL(38,18),
  ALTER COLUMN "leverage" TYPE DECIMAL(38,18),
  ALTER COLUMN "filledQty" TYPE DECIMAL(38,18),
  ADD COLUMN "sequence" BIGSERIAL NOT NULL;
CREATE UNIQUE INDEX "Order_sequence_key" ON "Order"("sequence");
CREATE INDEX "Order_userId_sequence_idx" ON "Order"("userId", "sequence");
CREATE INDEX "Order_status_type_idx" ON "Order"("status", "type");

ALTER TABLE "Fill"
  ALTER COLUMN "price" TYPE DECIMAL(38,18),
  ALTER COLUMN "qty" TYPE DECIMAL(38,18),
  ALTER COLUMN "createdAt" TYPE BIGINT,
  ADD COLUMN "sequence" BIGSERIAL NOT NULL;
CREATE UNIQUE INDEX "Fill_sequence_key" ON "Fill"("sequence");
CREATE UNIQUE INDEX "Fill_fillId_key" ON "Fill"("fillId");

CREATE TABLE "Balance" (
  "userId" TEXT PRIMARY KEY,
  "available" DECIMAL(38,18) NOT NULL,
  "locked" DECIMAL(38,18) NOT NULL
);

CREATE TABLE "Position" (
  "userId" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "side" "Side" NOT NULL,
  "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "qty" DECIMAL(38,18) NOT NULL,
  "margin" DECIMAL(38,18) NOT NULL,
  "leverage" DECIMAL(38,18) NOT NULL,
  "liquidationPrice" DECIMAL(38,18) NOT NULL,
  "pnL" DECIMAL(38,18),
  "averagePrice" DECIMAL(38,18) NOT NULL,
  PRIMARY KEY ("userId", "symbol", "side")
);

-- No seed/reset of existing users' balances. Legacy Map-only state must be
-- recovered separately; inventing balances from order records would lose P&L.
