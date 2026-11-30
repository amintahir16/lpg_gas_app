-- Store optional base gas rate per 11.8kg on vendor purchase batches for display and audit.
ALTER TABLE "vendor_purchase_batches" ADD COLUMN "basePricePer11_8kg" DECIMAL(10,2);

