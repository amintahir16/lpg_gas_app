import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { InventoryDeductionService } from '@/lib/inventory-deduction';
import { prisma } from '@/lib/db';
import { CylinderStatus } from '@prisma/client';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { buildPrismaCylinderVariantWhere, parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { logActivity, ActivityAction } from '@/lib/activityLogger';
import {
  notifyUserActivity,
  checkAllCylinderTypesForLowStock,
  checkAccessoriesForLowStock,
} from '@/lib/superAdminNotifier';
import { adoptLegacyB2bCustomerIfNeeded, getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { billDiscountAmount } from '@/lib/b2b-bill-discount';
import {
  isBalanceDiscountTransaction,
  outstandingOwedRupees,
} from '@/lib/b2b-balance-discount';
import { getB2bCustomerCylinderDueAggregatesFromPhysicalStock } from '@/lib/b2b-customer-cylinder-dues-from-stock';
import {
  b2bAssignHeldCylinderData,
  b2bReleaseHeldCylinderData,
  prismaB2bCustomerHeldCylinderWhere,
} from '@/lib/b2b-customer-cylinder-location';
import { buildCylinderVariantSummary } from '@/lib/cylinder-variant-summary';
import {
  invalidateB2BCustomerCache,
  recordB2BCustomerActivity,
  recordB2BCustomerBalanceImpact,
  recordB2BCustomerBalanceReduction,
  recordB2BCustomerCylinderIssue,
  recordB2BCustomerCylinderReturn,
} from '@/lib/b2b-activity-cache';

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const body = await request.json();
    const {
      transactionType,
      customerId,
      date,
      time,
      totalAmount,
      paidAmount,              // Amount paid at sale time (for SALE transactions)
      paymentMethod,           // Payment method if paid at sale
      paymentReference,
      notes,
      gasItems = [],
      accessoryItems = []
    } = body;

    // Validate and format date/time
    console.log('Received date/time data:', { date, time, dateType: typeof date, timeType: typeof time });

    const transactionDate = new Date(date);

    // Handle time parsing - if time is just HH:MM, combine with date
    let transactionTime;
    if (time) {
      if (time.includes('T') || time.includes(' ')) {
        // Full datetime string
        transactionTime = new Date(time);
      } else if (time.match(/^\d{1,2}:\d{2}$/)) {
        // Time only (HH:MM) - combine with date
        const [hours, minutes] = time.split(':');
        const combinedDateTime = new Date(date);
        combinedDateTime.setHours(parseInt(hours), parseInt(minutes), 0, 0);
        transactionTime = combinedDateTime;
      } else {
        // Try to parse as regular date
        transactionTime = new Date(time);
      }
    } else {
      transactionTime = new Date();
    }

    console.log('Parsed dates:', {
      transactionDate: transactionDate.toISOString(),
      transactionTime: transactionTime.toISOString(),
      dateValid: !isNaN(transactionDate.getTime()),
      timeValid: !isNaN(transactionTime.getTime())
    });

    if (isNaN(transactionDate.getTime())) {
      return NextResponse.json(
        { error: 'Invalid date format', receivedDate: date },
        { status: 400 }
      );
    }

    if (isNaN(transactionTime.getTime())) {
      return NextResponse.json(
        { error: 'Invalid time format', receivedTime: time },
        { status: 400 }
      );
    }

    // Calculate payment status and unpaid amount for SALE transactions
    let paidAmountValue: number | null = null;
    let unpaidAmountValue: number | null = null;
    let paymentStatus: string | null = null;

    if (transactionType === 'SALE' && paidAmount !== undefined) {
      const total = parseFloat(totalAmount);
      const paid = parseFloat(paidAmount) || 0;

      paidAmountValue = paid;
      unpaidAmountValue = Math.max(0, total - paid);

      // Determine payment status
      if (paid <= 0) {
        paymentStatus = 'UNPAID';
      } else if (paid >= total - 0.01) { // Allow small floating point tolerance
        paymentStatus = 'FULLY_PAID';
      } else {
        paymentStatus = 'PARTIAL';
      }
    }

    if (!customerId) {
      return NextResponse.json({ error: 'Customer ID is required' }, { status: 400 });
    }

    await adoptLegacyB2bCustomerIfNeeded(customerId, regionId);

    const paidCheck = paidAmount !== undefined && paidAmount !== null ? parseFloat(paidAmount) || 0 : 0;
    const amountCheck = parseFloat(totalAmount) || 0;
    const isUnifiedTransaction = body.isUnifiedTransaction === true;
    const unifiedSummary = body.unifiedSummary;

    if (paidCheck < 0) {
      return NextResponse.json(
        { error: 'Payment amount cannot be negative.' },
        { status: 400 }
      );
    }

    let discountAmount = 0;
    if (transactionType === 'SALE') {
      const requestedDiscount = billDiscountAmount(body.discountAmount);
      if (requestedDiscount > 0) {
        const gross = Math.round(
          Number(unifiedSummary?.deliveryTotal || 0) + Number(unifiedSummary?.accessoryTotal || 0)
        );
        if (!(gross > 0)) {
          return NextResponse.json(
            { error: 'Discount can only be applied to a sale with cylinders or accessories.' },
            { status: 400 }
          );
        }
        if (requestedDiscount > gross) {
          return NextResponse.json(
            { error: 'Discount cannot be more than the sale amount.' },
            { status: 400 }
          );
        }
        const buyback = Math.round(Number(unifiedSummary?.buybackCredit || 0));
        const expectedTotal = Math.round(gross - buyback - requestedDiscount);
        if (Math.abs(expectedTotal - Math.round(amountCheck)) > 1) {
          return NextResponse.json(
            { error: 'Discount does not match the transaction total.' },
            { status: 400 }
          );
        }
        discountAmount = requestedDiscount;
      }
    }

    if (transactionType === 'PAYMENT') {
      const customerForPay = await prisma.customer.findFirst({
        where: { id: customerId, ...regionScopedWhere(regionId) },
        select: { id: true },
      });
      if (!customerForPay) {
        return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
      }
      if (!Number.isFinite(amountCheck) || amountCheck <= 0) {
        return NextResponse.json(
          { error: 'Payment amount must be greater than zero.' },
          { status: 400 }
        );
      }
    }

    const isBalanceDiscount =
      transactionType === 'ADJUSTMENT' &&
      isBalanceDiscountTransaction({ notes, paymentReference, transactionType });
    let postedAmount = amountCheck;
    if (isBalanceDiscount) {
      postedAmount = Math.round(amountCheck);
      if (!Number.isFinite(postedAmount) || postedAmount <= 0) {
        return NextResponse.json(
          { error: 'Discount amount must be a whole rupee greater than zero.' },
          { status: 400 }
        );
      }
      const customerForDiscount = await prisma.customer.findFirst({
        where: { id: customerId, type: 'B2B', ...regionScopedWhere(regionId) },
        select: { ledgerBalance: true },
      });
      if (!customerForDiscount) {
        return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
      }
      const outstanding = outstandingOwedRupees(customerForDiscount.ledgerBalance);
      if (outstanding <= 0) {
        return NextResponse.json(
          { error: 'Discount can only be given when the customer owes a balance.' },
          { status: 400 }
        );
      }
      if (postedAmount > outstanding) {
        return NextResponse.json(
          {
            error: `Discount cannot be more than the outstanding balance of Rs ${outstanding.toLocaleString('en-PK')}.`,
          },
          { status: 400 }
        );
      }
    }

    // Start a transaction to ensure data consistency
    const result = await prisma.$transaction(async (tx) => {
      // Generate per-customer bill sequence number (1, 2, 3... for each customer)
      // Find the max existing bill number for this customer and use max + 1
      const existingTransactions = await tx.b2BTransaction.findMany({
        where: { customerId, ...regionScopedWhere(regionId) },
        select: { billSno: true },
        orderBy: { createdAt: 'desc' }
      });

      // Find the highest numeric bill number
      let maxBillNo = 0;
      for (const t of existingTransactions) {
        const num = parseInt(t.billSno, 10);
        if (!isNaN(num) && num > maxBillNo) {
          maxBillNo = num;
        }
      }

      // Next bill number is max + 1
      const nextBillNo = maxBillNo + 1;
      const billSno = String(nextBillNo);

      // Update customer's billSequence to keep it in sync
      await tx.customer.update({
        where: { id: customerId },
        data: { billSequence: nextBillNo }
      });

      // Create the transaction
      const transaction = await tx.b2BTransaction.create({
        data: {
          transactionType: transactionType as any,
          billSno,
          customerId,
          date: transactionDate,
          time: transactionTime,
          totalAmount: isBalanceDiscount ? postedAmount : parseFloat(totalAmount),
          discountAmount,
          ...(paidAmountValue !== null && { paidAmount: paidAmountValue }),
          ...(unpaidAmountValue !== null && { unpaidAmount: unpaidAmountValue }),
          ...((transactionType === 'SALE' || transactionType === 'PAYMENT') && paymentMethod && { paymentMethod: paymentMethod as any }),
          ...(transactionType === 'SALE' && paymentStatus && { paymentStatus: paymentStatus as any }),
          paymentReference: paymentReference || null,
          notes: notes || null,
          createdBy: session.user.id,
          ...(regionId ? { regionId } : {}),
        },
      });

      // Create transaction items
      const allItems = [...gasItems, ...accessoryItems].filter(item =>
        (item.delivered && item.delivered > 0) ||
        (item.quantity && item.quantity > 0) ||
        (item.emptyReturned && item.emptyReturned > 0)
      );

      if (allItems.length > 0) {
        await tx.b2BTransactionItem.createMany({
          data: allItems.map((item: any) => {
            // Calculate buyback amounts if:
            // 1. It's a BUYBACK transaction type, OR
            // 2. Item is marked as buyback (isBuyback: true), OR
            // 3. Item has remainingKg > 0 (indicating it's a buyback item in unified transaction)
            let buybackAmount = 0;
            let buybackTotal = 0;
            const buybackRate = item.buybackRate || 0.6; // Use provided rate or default to 60%
            const isBuybackItem = transactionType === 'BUYBACK' || item.isBuyback === true || (item.remainingKg && item.remainingKg > 0);

            if (isBuybackItem && item.remainingKg > 0 && item.originalSoldPrice > 0) {
              // Get capacity dynamically from cylinder type - fully flexible
              const totalKg = getCapacityFromTypeString(item.cylinderType);
              const remainingPercentage = item.remainingKg / totalKg;
              buybackAmount = item.originalSoldPrice * remainingPercentage * buybackRate;
              buybackTotal = buybackAmount * (item.emptyReturned || 1);
            }

            // Use pre-calculated buyback total from frontend if available
            if (item.buybackTotal && item.buybackTotal > 0) {
              buybackTotal = item.buybackTotal;
            }

            // Create product name with quality for stoves
            let productName = item.name || item.productName || (item.cylinderType ? `${item.cylinderType} Cylinder` : 'Gas Cylinder');
            if (item.name === 'Stove' && item.quality) {
              productName = `Stove ${item.quality}`;
            }

            return {
              transactionId: transaction.id,
              productId: item.productId || null, // B2B customer detail page doesn't send productId
              productName: productName,
              quantity: parseFloat(item.delivered || item.quantity || item.emptyReturned || 0),
              pricePerItem: parseFloat(item.pricePerItem || 0),
              totalPrice: isBuybackItem && buybackTotal > 0 ? buybackTotal : parseFloat(String((item.delivered || item.quantity || 0) * (item.pricePerItem || 0))),
              cylinderType: item.cylinderType,
              cylinderVariantKey: item.cylinderVariantKey?.trim() || null,
              returnedCondition: item.returnedCondition || (item.emptyReturned > 0 ? 'EMPTY' : null),
              // Only store remainingKg for actual buyback items (not empty returns)
              remainingKg: isBuybackItem && item.remainingKg > 0 ? parseFloat(item.remainingKg) : null,
              originalSoldPrice: isBuybackItem && item.originalSoldPrice > 0 ? parseFloat(item.originalSoldPrice) : null,
              // Only store buyback rate for actual buyback items
              buybackRate: isBuybackItem && item.remainingKg > 0 ? buybackRate : null,
              buybackPricePerItem: isBuybackItem && buybackAmount > 0 ? buybackAmount : null,
              buybackTotal: isBuybackItem && buybackTotal > 0 ? buybackTotal : null,
              // Store new fields
              category: item.category || null,
              // Gas: plant cost (for realized profit). Accessories: usage/cost fields.
              costPrice: item.cylinderType
                ? parseFloat(String(item.costPrice ?? 0)) || 0
                : (item.usagePrice !== undefined && item.usagePrice !== null)
                  ? parseFloat(item.usagePrice)
                  : (item.costPerPiece
                    ? parseFloat(item.costPerPiece)
                    : (item.costPrice ? parseFloat(item.costPrice) : 0)),
              sellingPrice: (item.sellingPrice !== undefined && item.sellingPrice !== null) ? parseFloat(item.sellingPrice) : (item.pricePerItem ? parseFloat(item.pricePerItem) : 0),
            };
          }),
        });
      }

      // Update customer ledger balance and cylinder due counts
      const customer = await tx.customer.findFirst({
        where: { id: customerId, ...regionScopedWhere(regionId) },
      });

      if (!customer) {
        throw new Error('Customer not found in current region');
      }

      let newLedgerBalance = parseFloat(customer.ledgerBalance.toString()) || 0;

      console.log(`Processing transaction type: ${transactionType}, amount: ${totalAmount}`);
      console.log(`Current ledger balance: ${newLedgerBalance}, Type: ${typeof newLedgerBalance}`);

      // Check if this is a unified transaction with buyback credit
      const isUnifiedTransaction = body.isUnifiedTransaction === true;
      const unifiedSummary = body.unifiedSummary;

      // Calculate total buyback credit from return items
      let totalBuybackCredit = 0;
      if (isUnifiedTransaction && unifiedSummary) {
        totalBuybackCredit = unifiedSummary.buybackCredit || 0;
      } else {
        // Legacy: calculate from gasItems
        totalBuybackCredit = gasItems.reduce((sum: number, item: any) => sum + (item.buybackTotal || 0), 0);
      }

      switch (transactionType) {
        case 'SALE':
          // For SALE transactions, calculate net amount including buyback credit
          const saleAmount = parseFloat(totalAmount);
          const buybackCreditAmount = totalBuybackCredit;

          // Net sale amount = sale total - buyback credit
          const netSaleAmount = saleAmount - buybackCreditAmount;

          // Unpaid = net amount - payment received
          const unpaid = unpaidAmountValue !== null
            ? Math.max(0, netSaleAmount - (paidAmountValue || 0))
            : netSaleAmount;

          console.log(`SALE transaction: total=${saleAmount}, buybackCredit=${buybackCreditAmount}, netSale=${netSaleAmount}`);
          console.log(`SALE transaction: paid=${paidAmountValue || 0}, unpaid=${unpaid}`);
          console.log(`SALE transaction: adding unpaid amount ${unpaid} to ledger balance`);

          // For unified transactions, use the balance impact directly if available
          if (isUnifiedTransaction && unifiedSummary && unifiedSummary.balanceImpact !== undefined) {
            newLedgerBalance += unifiedSummary.balanceImpact;
            console.log(`Using unified balance impact: ${unifiedSummary.balanceImpact}`);
          } else {
            const netImpact = Math.round(netSaleAmount) - (paidAmountValue || 0);
            newLedgerBalance += netImpact;
          }

          console.log(`New ledger balance after calculation: ${newLedgerBalance}`);

          break;
        case 'PAYMENT':
          // PAYMENT transactions decrease what customer owes
          newLedgerBalance -= parseFloat(totalAmount);
          break;
        case 'BUYBACK':
          newLedgerBalance -= parseFloat(totalAmount);
          break;
        case 'RETURN_EMPTY':
          break;
        case 'ADJUSTMENT':
        case 'CREDIT_NOTE':
          if (isBalanceDiscount) {
            const outstanding = outstandingOwedRupees(customer.ledgerBalance);
            if (postedAmount > outstanding) {
              throw new Error(
                `Discount cannot be more than the outstanding balance of Rs ${outstanding.toLocaleString('en-PK')}.`,
              );
            }
            newLedgerBalance -= postedAmount;
          } else {
            newLedgerBalance -= parseFloat(totalAmount);
          }
          break;
      }

      // Update cylinder inventory for sales (deduction) and returns (addition)
      if (transactionType === 'SALE' && gasItems.length > 0) {
        console.log(`Processing ${gasItems.length} gas items for inventory update`);
        for (const gasItem of gasItems) {
          console.log(`Gas item: ${gasItem.cylinderType}, delivered: ${gasItem.delivered}, emptyReturned: ${gasItem.emptyReturned}`);
          if (gasItem.delivered > 0) {
            // Find and update cylinders from inventory
            const cylinderType = gasItem.cylinderType;
            const variantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              gasItem.cylinderVariantKey,
            );

            const availableCylinders = await tx.cylinder.findMany({
              where: {
                ...variantWhere,
                currentStatus: CylinderStatus.FULL,
                ...regionScopedWhere(regionId),
              },
              take: gasItem.delivered
            });

            if (availableCylinders.length < gasItem.delivered) {
              throw new Error(`Insufficient inventory: Only ${availableCylinders.length} ${cylinderType} cylinders available, but ${gasItem.delivered} requested`);
            }

            // Update cylinders to "WITH_CUSTOMER" status
            await tx.cylinder.updateMany({
              where: {
                id: { in: availableCylinders.map(c => c.id) }
              },
              data: {
                currentStatus: CylinderStatus.WITH_CUSTOMER,
                ...b2bAssignHeldCylinderData(customer),
              }
            });

            console.log(`Deducted ${gasItem.delivered} ${cylinderType} cylinders from inventory`);
          }
        }
      }

      // Update inventory for accessories using professional deduction service
      if (transactionType === 'SALE' && accessoryItems.length > 0) {
        console.log('🔄 Processing accessories inventory deduction...');

        // Convert accessory items to the format expected by InventoryDeductionService
        const accessorySaleItems = accessoryItems
          .filter((item: any) => item.quantity > 0)
          .map((item: any) => ({
            category: item.productName.split(' - ')[0] || item.name || 'Unknown',
            itemType: item.productName.split(' - ')[1] || item.name || 'Unknown',
            quantity: item.quantity,
            pricePerItem: item.pricePerItem,
            totalPrice: item.totalPrice,
            // Vaporizer-specific fields
            isVaporizer: item.isVaporizer || false,
            usagePrice: item.usagePrice || 0,
            sellingPrice: item.sellingPrice || 0,
            costPerPiece: item.costPerPiece || 0
          }));

        if (accessorySaleItems.length > 0) {
          // Log vaporizer pricing information
          const vaporizerItems = accessorySaleItems.filter((item: any) => item.isVaporizer);
          if (vaporizerItems.length > 0) {
            console.log('🌫️ Processing vaporizer items:');
            vaporizerItems.forEach((item: any) => {
              console.log(`  - ${item.category} - ${item.itemType}: ${item.quantity} units`);
              console.log(`    Usage Price: ${item.usagePrice}`);
              console.log(`    Selling Price: ${item.sellingPrice}`);
              console.log(`    Cost Per Piece: ${item.costPerPiece}`);
              console.log(`    Total Price: ${item.totalPrice}`);
            });
          }

          // Validate inventory availability first
          const validation = await InventoryDeductionService.validateInventoryAvailability(accessorySaleItems, regionId);
          if (!validation.isValid) {
            throw new Error(`Inventory validation failed: ${validation.errors.join(', ')}`);
          }

          // Deduct from inventory
          await InventoryDeductionService.deductAccessoriesFromInventory(accessorySaleItems, regionId);
          console.log('✅ Accessories inventory deduction completed successfully');
        }
      }

      // Update inventory for returned cylinders (add back to stock)
      // Now also handles returns within SALE transactions (unified transactions)
      const hasReturns = gasItems.some((item: any) => item.emptyReturned > 0);
      if ((transactionType === 'BUYBACK' || transactionType === 'RETURN_EMPTY' || (transactionType === 'SALE' && hasReturns)) && gasItems.length > 0) {
        console.log('🔄 Processing returned cylinders for inventory...');
        for (const gasItem of gasItems) {
          if (gasItem.emptyReturned > 0) {
            const quantity = parseInt(gasItem.emptyReturned);
            const cylinderType = gasItem.cylinderType;
            if (quantity <= 0 || !cylinderType) continue;

            const variantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              gasItem.cylinderVariantKey,
            );

            const cylindersWithCustomer = await tx.cylinder.findMany({
              where: {
                ...variantWhere,
                currentStatus: CylinderStatus.WITH_CUSTOMER,
                ...prismaB2bCustomerHeldCylinderWhere({
                  customerId: customer.id,
                  customerName: customer.name,
                }),
                ...regionScopedWhere(regionId),
              },
              take: quantity
            });

              if (cylindersWithCustomer.length >= quantity) {
                // Update existing cylinders to EMPTY status
                await tx.cylinder.updateMany({
                  where: {
                    id: { in: cylindersWithCustomer.slice(0, quantity).map(c => c.id) }
                  },
                  data: {
                    currentStatus: CylinderStatus.EMPTY,
                    ...b2bReleaseHeldCylinderData('Store - Ready for Refill'),
                  }
                });
                console.log(`✅ Updated ${quantity} ${cylinderType} cylinders to EMPTY status in inventory`);
              } else {
                // If not enough cylinders found with customer, create new ones
                const cylindersToCreate = quantity - cylindersWithCustomer.length;
                if (cylindersWithCustomer.length > 0) {
                  await tx.cylinder.updateMany({
                    where: {
                      id: { in: cylindersWithCustomer.map(c => c.id) }
                    },
                    data: {
                      currentStatus: CylinderStatus.EMPTY,
                      ...b2bReleaseHeldCylinderData('Store - Ready for Refill'),
                    }
                  });
                }

                // Create new cylinders for the remaining quantity (region-scoped)
                const initialCylinderCount = await tx.cylinder.count();
                const parsed = gasItem.cylinderVariantKey
                  ? parseCylinderVariantKey(gasItem.cylinderVariantKey)
                  : null;
                const capDecimal =
                  parsed?.capacity ??
                  getCapacityFromTypeString(cylinderType);
                const typeNameCreated =
                  parsed?.normalizedTypeNameLower &&
                  parsed.normalizedTypeNameLower !== 'null'
                    ? parsed.normalizedTypeNameLower.replace(/\b\w/g, (c) => c.toUpperCase())
                    : null;

                for (let i = 0; i < cylindersToCreate; i++) {
                  const code = `CYL${String(initialCylinderCount + 1 + i).padStart(3, '0')}`;
                  await tx.cylinder.create({
                    data: {
                      code,
                      cylinderType,
                      ...(typeNameCreated ? { typeName: typeNameCreated } : {}),
                      capacity: capDecimal,
                      currentStatus: CylinderStatus.EMPTY,
                      location: 'Store - Ready for Refill',
                      ...(regionId ? { regionId } : {}),
                    },
                  });
                }
                console.log(`✅ Added ${quantity} empty ${cylinderType} cylinders to inventory (${cylindersWithCustomer.length} updated, ${cylindersToCreate} created)`);
              }
          }
        }
      }

      const inventoryRegionId = transaction.regionId ?? regionId ?? null;
      const cylinderDues = await getB2bCustomerCylinderDueAggregatesFromPhysicalStock(tx, {
        customerId: customer.id,
        customerName: customer.name || '',
        regionId: inventoryRegionId,
      });

      console.log(
        `Updating customer ${customerId} ledger balance to ${newLedgerBalance}; cylinder dues from stock:`,
        cylinderDues,
      );
      await tx.customer.update({
        where: { id: customerId },
        data: {
          ledgerBalance: newLedgerBalance,
          domestic118kgDue: cylinderDues.domestic118kgDue,
          standard15kgDue: cylinderDues.standard15kgDue,
          commercial454kgDue: cylinderDues.commercial454kgDue,
          updatedBy: session.user.id,
        },
      });

      return transaction;
    });

    // Optimistically update daily active cache immediately after commit (synchronous & reliable)
    if (customerId) {
      const totalNum = (isBalanceDiscount ? postedAmount : parseFloat(totalAmount)) || 0;
      const paidNum = paidAmountValue !== null ? paidAmountValue : (parseFloat(paidAmount) || 0);

      const hasReturns =
        Array.isArray(gasItems) &&
        gasItems.some((item: any) => (item.emptyReturned || 0) > 0 || (item.buybackQuantity || 0) > 0 || item.isBuyback);
      if (transactionType === 'RETURN_EMPTY' || transactionType === 'BUYBACK' || hasReturns) {
        recordB2BCustomerCylinderReturn(customerId, regionId);
        if (transactionType === 'BUYBACK') {
          recordB2BCustomerBalanceReduction(customerId, regionId);
          recordB2BCustomerBalanceImpact(customerId, -totalNum, regionId);
        }
      } else if (transactionType === 'PAYMENT' || transactionType === 'ADJUSTMENT' || transactionType === 'CREDIT_NOTE') {
        recordB2BCustomerBalanceReduction(customerId, regionId);
        recordB2BCustomerBalanceImpact(customerId, -totalNum, regionId);
      } else {
        recordB2BCustomerActivity(customerId, regionId);
        const saleImpact = totalNum - paidNum;
        recordB2BCustomerBalanceImpact(customerId, saleImpact, regionId);
        if (transactionType === 'SALE' && paidAmount && Number(paidAmount) > Number(totalAmount)) {
          recordB2BCustomerBalanceReduction(customerId, regionId);
        }
        const deliveredCylinders =
          transactionType === 'SALE' &&
          Array.isArray(gasItems) &&
          gasItems.some(
            (item: any) =>
              !!item.cylinderType &&
              Number(item.delivered || item.quantity || 0) > 0 &&
              !(Number(item.emptyReturned || 0) > 0),
          );
        if (deliveredCylinders) {
          recordB2BCustomerCylinderIssue(customerId, regionId);
        }
      }
      invalidateB2BCustomerCache(regionId);
    }

    // ---- Post-commit side effects: activity log + super-admin notifications ----
    try {
      const customerForLog = await prisma.customer.findFirst({
        where: { id: customerId, ...regionScopedWhere(regionId) },
        select: { name: true },
      });
      const customerName = customerForLog?.name || 'Customer';
      const total = isBalanceDiscount ? postedAmount : parseFloat(totalAmount);
      const transactionLink = `/customers/b2b/${customerId}?tx=${result.id}`;

      const detailsParts: string[] = [
        `Type: ${isBalanceDiscount ? 'BALANCE_DISCOUNT' : transactionType}`,
        `Customer: ${customerName}`,
        `Bill #: ${result.billSno}`,
        `Total: Rs ${total.toLocaleString()}`,
      ];
      if (paidAmountValue !== null) detailsParts.push(`Paid: Rs ${paidAmountValue.toLocaleString()}`);
      if (paymentMethod) detailsParts.push(`Method: ${paymentMethod}`);
      if (gasItems.length) detailsParts.push(`Gas items: ${gasItems.length}`);
      if (accessoryItems.length) detailsParts.push(`Accessories: ${accessoryItems.length}`);
      const cylinderSummary = buildCylinderVariantSummary(
        (gasItems as any[]).map((g) => ({
          cylinderType: g?.cylinderType ?? null,
          cylinderVariantKey: g?.cylinderVariantKey ?? null,
          quantity: Number(g?.delivered ?? g?.quantity ?? g?.emptyReturned ?? 0),
        })),
      );
      if (cylinderSummary) detailsParts.push(`Cylinders: ${cylinderSummary}`);

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.B2B_TRANSACTION_CREATED,
        entityType: 'B2B_TRANSACTION',
        entityId: result.id,
        details: detailsParts.join(' • '),
        link: transactionLink,
        regionId,
        metadata: {
          customerId,
          customerName,
          billSno: result.billSno,
          transactionType,
          totalAmount: total,
          paidAmount: paidAmountValue,
          paymentMethod: paymentMethod || null,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: isBalanceDiscount
          ? 'B2B balance discount'
          : `New B2B ${transactionType} transaction`,
        message: isBalanceDiscount
          ? `${session.user.name || session.user.email} gave a Rs ${total.toLocaleString()} balance discount to ${customerName} (Bill #${result.billSno}).`
          : `${session.user.name || session.user.email} recorded a B2B ${transactionType} of Rs ${total.toLocaleString()} for ${customerName} (Bill #${result.billSno}).${cylinderSummary ? ` Items: ${cylinderSummary}.` : ''}`,
        link: transactionLink,
        priority: 'MEDIUM',
        regionId,
        metadata: {
          domain: 'B2B_TRANSACTION',
          transactionId: result.id,
          customerId,
          customerName,
          billSno: result.billSno,
          totalAmount: total,
          cylinderSummary: cylinderSummary || null,
        },
      });

      // Low-stock checks (cylinders + accessories) after the transaction
      const cylinderTypesAffected = (gasItems as any[])
        .map((g) => g?.cylinderVariantKey?.trim() || g?.cylinderType)
        .filter(Boolean);
      if (cylinderTypesAffected.length > 0) {
        await checkAllCylinderTypesForLowStock(cylinderTypesAffected, regionId);
      }
      if (Array.isArray(accessoryItems) && accessoryItems.length > 0) {
        const accessoriesForCheck = (accessoryItems as any[])
          .filter((a) => (a?.delivered ?? a?.quantity ?? 0) > 0)
          .map((a) => {
            const productName: string = a?.name || a?.productName || '';
            const [category, ...rest] = productName.split(' - ');
            return {
              category: (category || a?.category || '').trim(),
              itemType: (rest.join(' - ') || a?.itemType || category || '').trim(),
            };
          })
          .filter((it: { category: string; itemType: string }) => it.category && it.itemType);
        if (accessoriesForCheck.length > 0) {
          await checkAccessoriesForLowStock(accessoriesForCheck, regionId);
        }
      }
    } catch (sideEffectError) {
      console.error('B2B transaction post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error('Error creating B2B transaction:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      {
        error: 'Failed to create B2B transaction',
        details: errorMessage,
        stack: error instanceof Error ? error.stack : undefined
      },
      { status: 500 }
    );
  }
}
