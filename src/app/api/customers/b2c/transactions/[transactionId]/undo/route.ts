import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { CylinderStatus, Prisma } from '@prisma/client';
import { parseInitialFillAllocations } from '@/lib/b2c-cylinder-inventory';
import { logActivity, ActivityAction } from '@/lib/activityLogger';
import {
  notifyUserActivity,
  checkAllCylinderTypesForLowStock,
} from '@/lib/superAdminNotifier';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { buildPrismaCylinderVariantWhere } from '@/lib/cylinder-variant-key';
import { formatB2cTransactionActivity } from '@/lib/transaction-activity-summary';
import { getCylinderTypeDisplayName } from '@/lib/cylinder-utils';
import {
  canUndoTransaction,
  TRANSACTION_UNDO_WINDOW_MESSAGE,
} from '@/lib/transaction-undo-window';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ transactionId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const { transactionId } = await params;
    const body = await request.json().catch(() => ({}));
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

    if (!reason) {
      return NextResponse.json(
        { error: 'A reason is required to undo a transaction' },
        { status: 400 }
      );
    }

    // Get the transaction with all details (region-scoped)
    const transaction = await prisma.b2CTransaction.findFirst({
      where: { id: transactionId, ...regionScopedWhere(regionId) },
      include: {
        customer: true,
        gasItems: true,
        securityItems: true,
        accessoryItems: true
      }
    });

    if (!transaction) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
    }

    if (transaction.voided) {
      return NextResponse.json({ error: 'Transaction is already voided' }, { status: 400 });
    }

    if (!canUndoTransaction(transaction.createdAt, { role: session.user.role })) {
      return NextResponse.json({ error: TRANSACTION_UNDO_WINDOW_MESSAGE }, { status: 403 });
    }

    /** Prefer the transaction's branch so inventory reversals never leak across regions when session has no region. */
    const inventoryRegionId = transaction.regionId ?? regionId ?? null;

    // Undo the transaction - reverse all changes
    await prisma.$transaction(async (tx) => {
      // 1. Mark transaction as voided
      await tx.b2CTransaction.update({
        where: { id: transactionId },
        data: {
          voided: true,
          voidedBy: session.user.id,
          voidedAt: new Date(),
          voidReason: reason
        }
      });

      // 2. Reverse customer profit
      const customer = await tx.b2CCustomer.findUnique({
        where: { id: transaction.customerId }
      });

      if (!customer) {
        throw new Error('Customer not found');
      }

      // Subtract the actual profit from customer
      const newTotalProfit = Math.max(0, parseFloat(customer.totalProfit.toString()) - parseFloat(transaction.actualProfit.toString()));

      await tx.b2CCustomer.update({
        where: { id: transaction.customerId },
        data: {
          totalProfit: newTotalProfit
        }
      });

      // 2b. Reverse gas items' initial fill allocations and refill swaps (EMPTY -> FULL)
      if (transaction.gasItems && transaction.gasItems.length > 0) {
        for (const gasItem of transaction.gasItems) {
          const allocations = parseInitialFillAllocations(gasItem.initialFillAllocations);
          for (const alloc of allocations) {
            const holding = await tx.b2CCylinderHolding.findUnique({
              where: { id: alloc.holdingId },
              select: { id: true, quantity: true, initialGasPending: true },
            });
            if (holding) {
              await tx.b2CCylinderHolding.update({
                where: { id: holding.id },
                data: {
                  initialGasPending: Math.min(holding.quantity, holding.initialGasPending + alloc.quantity),
                },
              });
            }
          }

          const swapQty = Number(gasItem.refillSwapQuantity) || 0;
          if (swapQty > 0) {
            const swapVariantWhere = buildPrismaCylinderVariantWhere(
              gasItem.cylinderType,
              gasItem.cylinderVariantKey,
            );
            const emptyCylinders = await tx.cylinder.findMany({
              where: {
                ...swapVariantWhere,
                currentStatus: CylinderStatus.EMPTY,
                location: 'Store - Ready for Refill',
                ...regionScopedWhere(inventoryRegionId),
              },
              orderBy: { updatedAt: 'desc' },
              take: swapQty,
            });

            if (emptyCylinders.length < swapQty) {
              throw new Error(
                `Cannot undo: this bill swapped ${swapQty} × ${getCylinderTypeDisplayName(gasItem.cylinderType)} (Full → Empty), but only ${emptyCylinders.length} empty cylinder(s) remain in store (the rest were refilled or moved).`,
              );
            }

            await tx.cylinder.updateMany({
              where: {
                id: { in: emptyCylinders.slice(0, swapQty).map((c) => c.id) },
              },
              data: {
                currentStatus: CylinderStatus.FULL,
                location: 'Store - Ready for Sale',
              },
            });
            console.log(`✅ Reversed gas refill swap: ${swapQty} ${gasItem.cylinderType} cylinder(s) back to FULL`);
          }
        }
      }

      // 3. Reverse security items (cylinder holdings)
      if (transaction.securityItems && transaction.securityItems.length > 0) {
        for (const item of transaction.securityItems) {
          if (!item.isReturn) {
            // Security deposit was made - need to reverse:
            // - Return cylinders from WITH_CUSTOMER back to FULL
            // - Delete cylinder holding records

            const cylinderType = item.cylinderType;
            const quantity = Number(item.quantity);
            const variantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              item.cylinderVariantKey,
            );

            // Find cylinders that are WITH_CUSTOMER for this customer
            const cylindersWithCustomer = await tx.cylinder.findMany({
              where: {
                ...variantWhere,
                currentStatus: CylinderStatus.WITH_CUSTOMER,
                location: { contains: `B2C Customer: ${customer.name}` },
                ...regionScopedWhere(inventoryRegionId),
              },
              orderBy: { updatedAt: 'desc' },
              take: quantity
            });

            if (cylindersWithCustomer.length >= quantity) {
              // Update back to FULL status
              await tx.cylinder.updateMany({
                where: {
                  id: { in: cylindersWithCustomer.slice(0, quantity).map(c => c.id) }
                },
                data: {
                  currentStatus: CylinderStatus.FULL,
                  location: 'Store - Ready for Sale'
                }
              });
              console.log(`✅ Reversed security deposit: Returned ${quantity} ${cylinderType} cylinders to inventory (FULL status)`);
            } else {
              throw new Error(
                `Cannot undo: this bill gave ${quantity} × ${getCylinderTypeDisplayName(cylinderType)} on security, but ${customer.name.trim()} now holds only ${cylindersWithCustomer.length}. Undo the later bills that returned them first.`
              );
            }

            // Delete cylinder holding records for this transaction
            // Match by customer, cylinder type, and issue date (transaction date)
            const holdingDeleteWhere = {
              customerId: transaction.customerId,
              cylinderType: item.cylinderType,
              issueDate: transaction.date,
              isReturned: false,
              ...(item.cylinderVariantKey?.trim()
                ? { cylinderVariantKey: item.cylinderVariantKey.trim() }
                : { cylinderVariantKey: null }),
            };

            const candidateHoldings = await tx.b2CCylinderHolding.findMany({
              where: holdingDeleteWhere,
              select: { id: true },
            });

            if (candidateHoldings.length > 0) {
              const candidateIdSet = new Set(candidateHoldings.map((h) => h.id));
              const otherGasItems = await tx.b2CTransactionGasItem.findMany({
                where: {
                  transaction: {
                    customerId: transaction.customerId,
                    voided: false,
                    id: { not: transactionId },
                  },
                  initialFillAllocations: { not: Prisma.DbNull },
                },
                select: {
                  initialFillAllocations: true,
                  transaction: { select: { billSno: true } },
                },
              });

              for (const otherItem of otherGasItems) {
                const otherAllocs = parseInitialFillAllocations(otherItem.initialFillAllocations);
                if (otherAllocs.some((a) => candidateIdSet.has(a.holdingId))) {
                  throw new Error(
                    `Cannot undo: Bill #${otherItem.transaction.billSno} used this security deposit's initial full cylinder. Undo Bill #${otherItem.transaction.billSno} first.`,
                  );
                }
              }
            }

            const deletedHoldings = await tx.b2CCylinderHolding.deleteMany({
              where: holdingDeleteWhere,
            });
            console.log(`✅ Deleted ${deletedHoldings.count} cylinder holding record(s) for ${cylinderType}`);
          } else {
            // Security return - need to reverse:
            // - Mark holdings as not returned
            // - Return cylinders from EMPTY back to WITH_CUSTOMER (or mark holdings as active)

            const cylinderType = item.cylinderType; // Use string directly
            const quantity = Number(item.quantity);

            // Find returned holdings and mark them as not returned
            // Match by customer, cylinder type, isReturned=true, and returnDate within same day as transaction
            const transactionDate = new Date(transaction.date);
            const transactionDateStart = new Date(transactionDate);
            transactionDateStart.setHours(0, 0, 0, 0);
            const transactionDateEnd = new Date(transactionDate);
            transactionDateEnd.setHours(23, 59, 59, 999);

            const returnedHoldings = await tx.b2CCylinderHolding.findMany({
              where: {
                customerId: transaction.customerId,
                cylinderType: item.cylinderType,
                isReturned: true,
                returnDate: {
                  gte: transactionDateStart,
                  lte: transactionDateEnd
                },
                ...(item.cylinderVariantKey?.trim()
                  ? { cylinderVariantKey: item.cylinderVariantKey.trim() }
                  : { cylinderVariantKey: null }),
              },
              orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
              take: quantity
            });

            for (const holding of returnedHoldings) {
              await tx.b2CCylinderHolding.update({
                where: { id: holding.id },
                data: {
                  isReturned: false,
                  returnDate: null,
                  returnDeduction: 0
                }
              });
            }

            // Find EMPTY cylinders that were returned and put them back WITH_CUSTOMER
            // Note: Some cylinders may have been newly created during the return, so we need to
            // prioritize most recently updated cylinders (likely from this transaction)
            const emptyVariantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              item.cylinderVariantKey,
            );
            const emptyCylinders = await tx.cylinder.findMany({
              where: {
                ...emptyVariantWhere,
                currentStatus: CylinderStatus.EMPTY,
                location: 'Store - Ready for Refill',
                ...regionScopedWhere(inventoryRegionId),
              },
              orderBy: { updatedAt: 'desc' },
              take: quantity
            });

            if (emptyCylinders.length >= quantity) {
              await tx.cylinder.updateMany({
                where: {
                  id: { in: emptyCylinders.slice(0, quantity).map(c => c.id) }
                },
                data: {
                  currentStatus: CylinderStatus.WITH_CUSTOMER,
                  location: `B2C Customer: ${customer.name}`
                }
              });
              console.log(`✅ Reversed security return: ${quantity} ${cylinderType} cylinders back to WITH_CUSTOMER`);
            } else {
              throw new Error(
                `Cannot undo: this bill took back ${quantity} × ${getCylinderTypeDisplayName(cylinderType)}, but only ${emptyCylinders.length} empty in store can be given back (the rest were refilled or moved).`
              );
            }
          }
        }
      }

      // 4. Reverse accessory items - return to inventory
      // B2C uses InventoryDeductionService which uses CustomItem table (same as B2B)
      if (transaction.accessoryItems && transaction.accessoryItems.length > 0) {
        for (const item of transaction.accessoryItems) {
          if (item.quantity <= 0) continue;

          const quantity = Number(item.quantity);
          const productName = item.productName || '';

          // Parse category and itemType from productName (format: "Category - ItemType")
          const parts = productName.split(' - ');
          const category = parts[0] || '';
          const itemType = parts[1] || category; // Fallback to category if no separator

          console.log(`Reversing accessory: ${category} - ${itemType}, quantity: ${quantity}`);

          // Try to find in CustomItem table (region-scoped)
          const customItem = await tx.customItem.findFirst({
            where: {
              name: category,
              type: itemType,
              isActive: true,
              ...regionScopedWhere(inventoryRegionId),
            }
          });

          if (customItem) {
            // Reverse the deduction by incrementing quantity
            const newQuantity = customItem.quantity + quantity;
            const newTotalCost = newQuantity * Number(customItem.costPerPiece);

            await tx.customItem.update({
              where: { id: customItem.id },
              data: {
                quantity: newQuantity,
                totalCost: newTotalCost,
                updatedAt: new Date()
              }
            });
            console.log(`✅ Returned ${quantity} ${productName} to CustomItem inventory. New stock: ${newQuantity}`);
          } else {
            // Try Product table as fallback (region-scoped)
            const products = await tx.product.findMany({
              where: {
                OR: [
                  { name: { contains: category, mode: 'insensitive' } },
                  { name: { contains: productName, mode: 'insensitive' } }
                ],
                ...regionScopedWhere(inventoryRegionId),
              }
            });

            if (products.length > 0) {
              // Increment stock for the first matching product
              await tx.product.update({
                where: { id: products[0].id },
                data: {
                  stockQuantity: {
                    increment: quantity
                  }
                }
              });
              console.log(`✅ Returned ${quantity} ${productName} to Product inventory`);
            } else {
              throw new Error(
                `Cannot undo: inventory item "${productName}" no longer exists, so its ${quantity} unit(s) cannot be returned to stock.`
              );
            }
          }
        }
      }

      // Note: Gas items' refill swaps and initial fill allocations were reversed in step 2b above.
    });

    const activityRegionId = inventoryRegionId ?? regionId;

    // ---- Post-commit side effects ----
    try {
      const customerName = transaction.customer?.name || 'B2C Customer';
      const total = parseFloat((transaction.finalAmount ?? transaction.totalAmount).toString());
      const link = `/customers/b2c/${transaction.customerId}?tx=${transaction.id}`;
      const activity = formatB2cTransactionActivity({
        customerName,
        billSno: transaction.billSno,
        finalAmount: transaction.finalAmount,
        totalAmount: transaction.totalAmount,
        discountAmount: transaction.discountAmount,
        deliveryCharges: transaction.deliveryCharges,
        paymentMethod: transaction.paymentMethod,
        gasItems: transaction.gasItems,
        securityItems: transaction.securityItems,
        accessoryItems: transaction.accessoryItems,
        voided: true,
        voidReason: reason,
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.B2C_TRANSACTION_VOIDED,
        entityType: 'B2C_TRANSACTION',
        entityId: transaction.id,
        details: activity.details,
        link,
        regionId: activityRegionId,
        metadata: {
          customerId: transaction.customerId,
          customerName,
          billSno: transaction.billSno,
          totalAmount: total,
          reason,
          cylinderSummary: activity.itemSummary || null,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: activity.actionLabel ? `B2C ${activity.actionLabel} voided` : 'B2C transaction voided',
        message: `${session.user.name || session.user.email} voided a B2C ${activity.actionLabel || 'transaction'} of Rs ${total.toLocaleString()} for ${customerName} (Bill #${transaction.billSno}).${activity.itemSummary ? ` ${activity.itemSummary}.` : ''}`,
        link,
        priority: 'HIGH',
        regionId: activityRegionId,
        metadata: {
          domain: 'B2C_TRANSACTION_VOIDED',
          transactionId: transaction.id,
          customerId: transaction.customerId,
          customerName,
          billSno: transaction.billSno,
          totalAmount: total,
          cylinderSummary: activity.itemSummary || null,
        },
      });

      const cylinderTypesAffected = [
        ...(transaction.gasItems || [])
          .map((g: any) => ({ cylinderType: g.cylinderType, cylinderVariantKey: g.cylinderVariantKey ?? null }))
          .filter((x: any) => x.cylinderType),
        ...(transaction.securityItems || [])
          .map((s: any) => ({ cylinderType: s.cylinderType, cylinderVariantKey: s.cylinderVariantKey ?? null }))
          .filter((x: any) => x.cylinderType),
      ];
      if (cylinderTypesAffected.length > 0) {
        await checkAllCylinderTypesForLowStock(cylinderTypesAffected, activityRegionId);
      }
    } catch (sideEffectError) {
      console.error('B2C undo post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json({
      success: true,
      message: 'Transaction successfully voided and all changes reversed'
    });
  } catch (error) {
    console.error('Error undoing transaction:', error);
    if (error instanceof Error && error.message.startsWith('Cannot undo:')) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json(
      { error: 'Failed to undo transaction', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}

