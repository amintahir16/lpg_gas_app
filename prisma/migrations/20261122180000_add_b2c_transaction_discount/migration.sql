-- Bill-level B2C discount. Existing rows stay at 0 so historical totals do not change.
ALTER TABLE "b2c_transactions" ADD COLUMN "discountAmount" DECIMAL(10,2) NOT NULL DEFAULT 0;
