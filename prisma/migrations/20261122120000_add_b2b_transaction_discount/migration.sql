-- Bill-level B2B discount. Existing rows stay at 0 so historical totals do not change.
ALTER TABLE "b2b_transactions" ADD COLUMN "discountAmount" DECIMAL(10,2) NOT NULL DEFAULT 0;
