-- CreateTable: warehouse loose gas sales (sold by kg, independent of cylinder inventory)
CREATE TABLE "loose_gas_sales" (
    "id" TEXT NOT NULL,
    "billSno" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "time" TIMESTAMP(3) NOT NULL,
    "customerName" TEXT NOT NULL DEFAULT 'Walk-in Customer',
    "customerPhone" TEXT,
    "quantityKg" DECIMAL(10,2) NOT NULL,
    "pricePerKg" DECIMAL(10,2) NOT NULL,
    "totalAmount" DECIMAL(10,2) NOT NULL,
    "costPerKg" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "totalCost" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "actualProfit" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "voidedBy" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "regionId" TEXT,

    CONSTRAINT "loose_gas_sales_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "loose_gas_sales_regionId_idx" ON "loose_gas_sales"("regionId");

-- CreateIndex
CREATE INDEX "loose_gas_sales_regionId_date_idx" ON "loose_gas_sales"("regionId", "date");

-- CreateIndex
CREATE INDEX "loose_gas_sales_date_idx" ON "loose_gas_sales"("date");

-- CreateIndex
CREATE INDEX "loose_gas_sales_createdAt_idx" ON "loose_gas_sales"("createdAt");

-- AddForeignKey
ALTER TABLE "loose_gas_sales" ADD CONSTRAINT "loose_gas_sales_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

