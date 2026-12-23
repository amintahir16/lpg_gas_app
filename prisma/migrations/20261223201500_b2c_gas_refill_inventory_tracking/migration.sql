-- Track unbilled initial gas fills on B2C holdings and exact FULL->EMPTY refill swaps on B2C gas items.
-- Existing rows default to 0 / NULL so historical holdings and transactions remain unaffected.
ALTER TABLE "b2c_cylinder_holdings" ADD COLUMN "initialGasPending" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "b2c_transaction_gas_items" ADD COLUMN "refillSwapQuantity" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "b2c_transaction_gas_items" ADD COLUMN "initialFillAllocations" JSONB;

