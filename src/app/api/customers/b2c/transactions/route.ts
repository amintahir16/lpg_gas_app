import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { InventoryDeductionService } from '@/lib/inventory-deduction';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import {
  buildPrismaCylinderVariantWhere,
  parseCylinderVariantKey,
} from '@/lib/cylinder-variant-key';
import { CylinderStatus, Prisma } from '@prisma/client';
import { B2cInitialFillAllocation } from '@/lib/b2c-cylinder-inventory';
import { logActivity, ActivityAction } from '@/lib/activityLogger';
import {
  notifyUserActivity,
  checkAllCylinderTypesForLowStock,
  checkAccessoriesForLowStock,
} from '@/lib/superAdminNotifier';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { formatB2cTransactionActivity } from '@/lib/transaction-activity-summary';
import { normalizePaymentMethodKey } from '@/lib/payment-methods';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import { billDiscountAmount } from '@/lib/b2b-bill-discount';

// Define types for transaction items
interface TransactionGasItem {
  cylinderType?: string;
  cylinderVariantKey?: string | null;
  quantity: number;
  pricePerItem: number;
  costPrice?: number;
  forceRefillSwap?: boolean;
}

interface TransactionSecurityItem {
  cylinderType: string;
  cylinderVariantKey?: string | null;
  quantity: number;
  pricePerItem: number;
  isReturn?: boolean;
}

interface TransactionAccessoryItem {
  itemName?: string;
  category?: string;
  itemType?: string;
  quantity: number;
  pricePerItem: number;
  totalPrice?: number;
  costPrice?: number;
  costPerPiece?: number;
  isVaporizer?: boolean;
  usagePrice?: number;
  sellingPrice?: number;
}

interface AccessorySaleItem {
  category: string;
  itemType: string;
  quantity: number;
  pricePerItem: number;
  totalPrice: number;
  // Vaporizer-specific fields
  isVaporizer?: boolean;
  usagePrice?: number; // Cost Price - for charging usage (not deducted from inventory)
  sellingPrice?: number; // Selling Price - for selling vaporizer (deducted from inventory)
  costPerPiece?: number;
}

function gasItemCapacityKg(item: TransactionGasItem): number {
  if (!item.cylinderType) return 0;
  const parsed = item.cylinderVariantKey
    ? parseCylinderVariantKey(item.cylinderVariantKey)
    : null;
  if (parsed?.capacity != null && Number.isFinite(parsed.capacity)) {
    return parsed.capacity;
  }
  return getCapacityFromTypeString(item.cylinderType);
}

function b2cActiveHoldingFilter(
  customerId: string,
  cylinderType: string,
  variantKey?: string | null,
) {
  const key = variantKey?.trim() || null;
  return {
    customerId,
    cylinderType,
    isReturned: false,
    ...(key
      ? {
        OR: [{ cylinderVariantKey: key }, { cylinderVariantKey: null }],
      }
      : { cylinderVariantKey: null }),
  };
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const body = await request.json();
    const {
      customerId,
      date,
      time,
      deliveryCharges = 0,
      deliveryCost = 0,
      paymentMethod = 'CASH',
      notes,
      gasItems = [] as TransactionGasItem[],
      securityItems = [] as TransactionSecurityItem[],
      accessoryItems = [] as TransactionAccessoryItem[]
    } = body;

    // Same wallet keys as B2B / expenses (Cash, Bank Transfer, Easypaisa, Jazz Cash)
    const methodKey = normalizePaymentMethodKey(paymentMethod) || 'CASH';

    // Validate required fields
    if (!customerId || (!gasItems.length && !securityItems.length && !accessoryItems.length)) {
      return NextResponse.json(
        { error: 'Customer ID and at least one item is required' },
        { status: 400 }
      );
    }

    // Check if customer exists and get margin category (region-scoped)
    const customer = await prisma.b2CCustomer.findFirst({
      where: { id: customerId, ...regionScopedWhere(regionId) },
      include: { marginCategory: true }
    });

    if (!customer) {
      return NextResponse.json(
        { error: 'Customer not found in current region' },
        { status: 404 }
      );
    }

    // Calculate revenue totals before taking a bill number, so a rejected discount does not skip a number.
    const gasTotal = gasItems.reduce((sum: number, item: TransactionGasItem) => sum + (item.pricePerItem * item.quantity), 0);
    const securityTotal = securityItems.reduce((sum: number, item: TransactionSecurityItem) => sum + (item.pricePerItem * item.quantity), 0);
    // Accessories: use totalPrice if provided (from ProfessionalAccessorySelector), otherwise calculate
    const accessoryTotal = accessoryItems.reduce((sum: number, item: TransactionAccessoryItem) => {
      return sum + (item.totalPrice || (item.pricePerItem * item.quantity));
    }, 0);
    const deliveryChargeAmount = Number(deliveryCharges) || 0;
    const discountableGross = Math.round(gasTotal + accessoryTotal + deliveryChargeAmount);
    const discountAmount = billDiscountAmount(body.discountAmount);
    if (discountAmount > 0 && discountableGross <= 0) {
      return NextResponse.json(
        { error: 'Discount can only be applied to gas, accessories, or delivery charges.' },
        { status: 400 }
      );
    }
    if (discountAmount > discountableGross) {
      return NextResponse.json(
        { error: 'Discount cannot be more than the gas, accessory, and delivery total.' },
        { status: 400 }
      );
    }
    const totalAmount = gasTotal + securityTotal + accessoryTotal - discountAmount;
    const finalAmount = totalAmount + deliveryChargeAmount;

    // Generate per-customer sequential bill number
    const updatedCustomer = await prisma.b2CCustomer.update({
      where: { id: customerId },
      data: { billSequence: { increment: 1 } }
    });
    const billSno = updatedCustomer.billSequence.toString();

    // Calculate cost totals
    // Calculate cost totals
    const gasCost = gasItems.reduce((sum: number, item: TransactionGasItem) => sum + ((item.costPrice || 0) * item.quantity), 0);
    // Accessories: use costPrice if provided, otherwise calculate from costPerPiece
    const accessoryCost = accessoryItems.reduce((sum: number, item: TransactionAccessoryItem) => {
      if (item.costPrice !== undefined) {
        return sum + (item.costPrice * item.quantity);
      }
      // Fallback: use costPerPiece * quantity (for new ProfessionalAccessorySelector format)
      return sum + ((item.costPerPiece || 0) * item.quantity);
    }, 0);

    // Security return: entered Return Amount is refunded to customer; remaining deposit is retained as profit (see return loop).

    // Realized gas profit tracks edited unit price: (sell − cost) × qty.
    // Margin category still drives default pricing; used as fallback if cost missing.
    const gasProfit = gasItems.reduce((total: number, item: TransactionGasItem) => {
      if (!item.cylinderType) return total;
      return total + calculateGasLineProfit({
        pricePerItem: item.pricePerItem,
        quantity: item.quantity,
        costPrice: item.costPrice,
        capacityKg: gasItemCapacityKg(item),
        marginPerKg: customer.marginCategory
          ? Number(customer.marginCategory.marginPerKg)
          : null,
      });
    }, 0);

    const accessoryProfit = accessoryTotal - accessoryCost;
    const deliveryProfit = deliveryChargeAmount - Number(deliveryCost || 0);

    const totalCost = gasCost + accessoryCost;
    // Note: actualProfit will be updated inside transaction to include security return deductions.
    // The bill discount reduces profit once; line prices stay unchanged.
    const actualProfit = gasProfit + accessoryProfit + deliveryProfit - discountAmount;

    // Parse transaction date and time
    const txDate = new Date(date);
    let txTime: Date;
    if (time) {
      const parsedTime = new Date(time);
      if (!isNaN(parsedTime.getTime())) {
        if (parsedTime.getFullYear() < 2020 && txDate.getFullYear() >= 2020) {
          txTime = new Date(txDate);
          txTime.setHours(parsedTime.getHours(), parsedTime.getMinutes(), parsedTime.getSeconds(), parsedTime.getMilliseconds());
        } else {
          txTime = parsedTime;
        }
      } else if (typeof time === 'string' && time.match(/^\d{1,2}:\d{2}/)) {
        const [hours, minutes] = time.split(':');
        txTime = new Date(txDate);
        txTime.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0, 0);
      } else {
        txTime = new Date(txDate);
      }
    } else {
      txTime = new Date(txDate);
    }

    // Create transaction with all items in a transaction
    let calculatedSecurityReturnProfit = 0;
    const transaction = await prisma.$transaction(async (tx) => {
      // Create the main transaction
      const newTransaction = await tx.b2CTransaction.create({
        data: {
          billSno,
          customerId,
          date: txDate,
          time: txTime,
          totalAmount,
          deliveryCharges: deliveryChargeAmount,
          discountAmount,
          finalAmount,
          totalCost,
          deliveryCost: Number(deliveryCost || 0),
          actualProfit,
          paymentMethod: methodKey,
          notes: notes || null,
          createdBy: session.user.id,
          ...(regionId ? { regionId } : {}),
        }
      });

      // Track holdings created in THIS transaction so same-bill gas fills consume them before prior pending fills.
      const sameBillHoldingIds = new Set<string>();

      // Create security items and cylinder holdings
      if (securityItems.length > 0) {
        await tx.b2CTransactionSecurityItem.createMany({
          data: securityItems.map((item: TransactionSecurityItem) => ({
            transactionId: newTransaction.id,
            cylinderType: item.cylinderType,
            cylinderVariantKey: item.cylinderVariantKey?.trim() || null,
            quantity: item.quantity,
            pricePerItem: item.pricePerItem,
            totalPrice: item.pricePerItem * item.quantity,
            isReturn: item.isReturn
          }))
        });

        // Create or update cylinder holdings and deduct from inventory when security is paid
        for (const item of securityItems) {
          if (!item.isReturn) {
            // New security deposit - deduct from inventory and create cylinder holding record
            const cylinderType = item.cylinderType; // Use string directly
            const variantKeyStored = item.cylinderVariantKey?.trim() || null;

            const variantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              variantKeyStored,
            );

            // Find available cylinders of this type (region-scoped, FULL status)
            const availableCylinders = await tx.cylinder.findMany({
              where: {
                ...variantWhere,
                currentStatus: CylinderStatus.FULL,
                ...regionScopedWhere(regionId),
              },
              take: item.quantity
            });

            if (availableCylinders.length < item.quantity) {
              throw new Error(`Insufficient inventory: Only ${availableCylinders.length} ${cylinderType} cylinders available, but ${item.quantity} requested for security deposit`);
            }

            // Update cylinders to "WITH_CUSTOMER" status (customer is getting the cylinder body)
            await tx.cylinder.updateMany({
              where: {
                id: { in: availableCylinders.map(c => c.id) }
              },
              data: {
                currentStatus: CylinderStatus.WITH_CUSTOMER,
                location: `B2C Customer: ${customer.name || 'B2C Customer'}`
              }
            });

            // Create cylinder holding record (shown in Current Cylinder Holdings card)
            // Region scope is inherited via the customer relation
            const createdHolding = await tx.b2CCylinderHolding.create({
              data: {
                customerId,
                cylinderType: item.cylinderType,
                cylinderVariantKey: variantKeyStored,
                quantity: item.quantity,
                initialGasPending: item.quantity,
                securityAmount: item.pricePerItem,
                issueDate: new Date(date),
              }
            });
            sameBillHoldingIds.add(createdHolding.id);

            console.log(`[B2C] Security deposit: Deducted ${item.quantity} ${cylinderType} cylinder(s) from inventory (FULL → WITH_CUSTOMER) and created holding record`);
          } else {
            // Return - mark cylinder holdings as returned
            const holdings = await tx.b2CCylinderHolding.findMany({
              where: b2cActiveHoldingFilter(
                customerId,
                item.cylinderType,
                item.cylinderVariantKey,
              ),
              orderBy: [{ issueDate: 'desc' }, { id: 'desc' }]
            });

            const refundPerCylinder = Math.max(0, Number(item.pricePerItem) || 0);
            const matchedSlices: Array<{ holding: (typeof holdings)[number]; returnQuantity: number }> = [];
            let remainingQuantity = item.quantity;
            for (const holding of holdings) {
              if (remainingQuantity <= 0) break;
              const returnQuantity = Math.min(remainingQuantity, holding.quantity);
              matchedSlices.push({ holding, returnQuantity });
              remainingQuantity -= returnQuantity;
            }

            const totalReturnedQty = matchedSlices.reduce((s, m) => s + m.returnQuantity, 0);
            const totalOriginalSecurity = matchedSlices.reduce(
              (s, m) => s + Number(m.holding.securityAmount) * m.returnQuantity,
              0
            );
            const totalRefund = refundPerCylinder * totalReturnedQty;

            if (totalReturnedQty > 0 && totalRefund > totalOriginalSecurity) {
              throw new Error(
                `Return amount (Rs ${totalRefund.toLocaleString()}) cannot exceed held security deposit (Rs ${totalOriginalSecurity.toLocaleString()})`
              );
            }

            // Refund entered Return Amount to customer; retain remaining deposit as profit
            let remainingRefund = totalRefund;
            let remainingOriginal = totalOriginalSecurity;
            for (let idx = 0; idx < matchedSlices.length; idx++) {
              const { holding, returnQuantity } = matchedSlices[idx];
              const sliceOriginal = Number(holding.securityAmount) * returnQuantity;
              remainingOriginal -= sliceOriginal;
              const minRefundNeededHere = Math.max(0, remainingRefund - remainingOriginal);
              const desiredRefund = refundPerCylinder * returnQuantity;
              const sliceRefund = Math.min(
                sliceOriginal,
                Math.max(minRefundNeededHere, Math.min(desiredRefund, remainingRefund))
              );
              remainingRefund -= sliceRefund;
              const totalDeduction = Math.max(0, sliceOriginal - sliceRefund);

              calculatedSecurityReturnProfit += totalDeduction;

              await tx.b2CCylinderHolding.update({
                where: { id: holding.id },
                data: {
                  returnDate: new Date(date),
                  isReturned: true,
                  returnDeduction: totalDeduction
                }
              });
            }
          }
        }
      }

      // Create gas items with cost/profit tracking and exact cylinder refill swap accounting.
      // Runs after security items so same-bill deposits already exist and returned holdings are closed.
      if (gasItems.length > 0) {
        const gasItemRows: Prisma.B2CTransactionGasItemCreateManyInput[] = [];

        for (const item of gasItems) {
          const totalPrice = item.pricePerItem * item.quantity;
          const costPrice = item.costPrice || 0;
          const totalCost = costPrice * item.quantity;
          const profitMargin = calculateGasLineProfit({
            pricePerItem: item.pricePerItem,
            quantity: item.quantity,
            costPrice,
            capacityKg: gasItemCapacityKg(item),
            marginPerKg: customer.marginCategory
              ? Number(customer.marginCategory.marginPerKg)
              : null,
          });

          const allocations: B2cInitialFillAllocation[] = [];
          let refillSwapQuantity = 0;

          if (item.cylinderType && item.quantity > 0) {
            const pendingHoldings = await tx.b2CCylinderHolding.findMany({
              where: {
                ...b2cActiveHoldingFilter(
                  customerId,
                  item.cylinderType,
                  item.cylinderVariantKey,
                ),
                initialGasPending: { gt: 0 },
              },
              orderBy: [{ issueDate: 'asc' }, { id: 'asc' }],
            });

            const sameBillHoldings = pendingHoldings.filter((h) => sameBillHoldingIds.has(h.id));
            const priorHoldings = pendingHoldings.filter((h) => !sameBillHoldingIds.has(h.id));

            let remainingQty = Math.floor(Number(item.quantity) || 0);

            // 1. Consume same-bill deposit pending fills first (already moved FULL -> WITH_CUSTOMER)
            for (const holding of sameBillHoldings) {
              if (remainingQty <= 0) break;
              const take = Math.min(remainingQty, holding.initialGasPending);
              if (take <= 0) continue;
              await tx.b2CCylinderHolding.update({
                where: { id: holding.id },
                data: { initialGasPending: holding.initialGasPending - take },
              });
              allocations.push({ holdingId: holding.id, quantity: take });
              remainingQty -= take;
            }

            // 2. Consume or settle prior-bill deposit pending fills
            if (remainingQty > 0 && priorHoldings.length > 0) {
              if (item.forceRefillSwap) {
                let toSettle = remainingQty;
                for (const holding of priorHoldings) {
                  if (toSettle <= 0) break;
                  const take = Math.min(toSettle, holding.initialGasPending);
                  if (take <= 0) continue;
                  await tx.b2CCylinderHolding.update({
                    where: { id: holding.id },
                    data: { initialGasPending: holding.initialGasPending - take },
                  });
                  allocations.push({ holdingId: holding.id, quantity: take });
                  toSettle -= take;
                }
              } else {
                for (const holding of priorHoldings) {
                  if (remainingQty <= 0) break;
                  const take = Math.min(remainingQty, holding.initialGasPending);
                  if (take <= 0) continue;
                  await tx.b2CCylinderHolding.update({
                    where: { id: holding.id },
                    data: { initialGasPending: holding.initialGasPending - take },
                  });
                  allocations.push({ holdingId: holding.id, quantity: take });
                  remainingQty -= take;
                }
              }
            }

            // 3. Any remaining quantity is a refill swap (FULL -> EMPTY)
            refillSwapQuantity = remainingQty;
            if (refillSwapQuantity > 0) {
              const variantWhere = buildPrismaCylinderVariantWhere(
                item.cylinderType,
                item.cylinderVariantKey,
              );
              const availableFullCylinders = await tx.cylinder.findMany({
                where: {
                  ...variantWhere,
                  currentStatus: CylinderStatus.FULL,
                  ...regionScopedWhere(regionId),
                },
                take: refillSwapQuantity,
              });

              if (availableFullCylinders.length < refillSwapQuantity) {
                throw new Error(
                  `Insufficient inventory: Only ${availableFullCylinders.length} ${item.cylinderType} full cylinder(s) available, but ${refillSwapQuantity} requested for refill swap`,
                );
              }

              await tx.cylinder.updateMany({
                where: {
                  id: { in: availableFullCylinders.map((c) => c.id) },
                },
                data: {
                  currentStatus: CylinderStatus.EMPTY,
                  location: 'Store - Ready for Refill',
                },
              });

              console.log(
                `[B2C] Gas refill swap: Moved ${refillSwapQuantity} ${item.cylinderType} cylinder(s) (FULL → EMPTY)`,
              );
            }
          }

          gasItemRows.push({
            transactionId: newTransaction.id,
            cylinderType: item.cylinderType || '',
            cylinderVariantKey: item.cylinderVariantKey?.trim() || null,
            quantity: item.quantity,
            pricePerItem: item.pricePerItem,
            totalPrice,
            costPrice,
            totalCost,
            profitMargin,
            refillSwapQuantity,
            ...(allocations.length > 0
              ? { initialFillAllocations: allocations as unknown as Prisma.InputJsonValue }
              : {}),
          });
        }

        await tx.b2CTransactionGasItem.createMany({ data: gasItemRows });
      }

      // Create accessory items with cost and profit tracking
      if (accessoryItems.length > 0) {
        await tx.b2CTransactionAccessoryItem.createMany({
          data: accessoryItems.map((item: TransactionAccessoryItem) => {
            // Use totalPrice if provided (from ProfessionalAccessorySelector), otherwise calculate
            const totalPrice = item.totalPrice || (item.pricePerItem * item.quantity);
            // Use costPrice if provided, otherwise use costPerPiece * quantity
            const costPrice = item.costPrice !== undefined ? item.costPrice : (item.costPerPiece || 0);
            const totalCost = costPrice * item.quantity;
            const profitMargin = totalPrice - totalCost;

            return {
              transactionId: newTransaction.id,
              productName: item.itemName,
              quantity: item.quantity,
              pricePerItem: item.pricePerItem,
              totalPrice,
              costPrice,
              totalCost,
              profitMargin
            };
          })
        });
      }

      // ===== INVENTORY INTEGRATION =====

      // 1. Gas refill swaps (FULL -> EMPTY) are applied above during gas item creation
      //    after security deposit holdings (same-bill and prior-bill) are accounted for.

      // 2. Return cylinders back to inventory when customer returns them
      if (securityItems.length > 0) {
        for (const securityItem of securityItems) {
          if (securityItem.isReturn && securityItem.quantity > 0) {
            const cylinderType = securityItem.cylinderType;
            const variantWhere = buildPrismaCylinderVariantWhere(
              cylinderType,
              securityItem.cylinderVariantKey,
            );

            // Find cylinders that are with THIS specific B2C customer (region-scoped)
            const cylindersWithCustomer = await tx.cylinder.findMany({
              where: {
                ...variantWhere,
                currentStatus: CylinderStatus.WITH_CUSTOMER,
                location: { contains: `B2C Customer: ${customer.name}` },
                ...regionScopedWhere(regionId),
              },
              take: securityItem.quantity
            });

            if (cylindersWithCustomer.length >= securityItem.quantity) {
              // Update existing cylinders to EMPTY status
              await tx.cylinder.updateMany({
                where: {
                  id: { in: cylindersWithCustomer.slice(0, securityItem.quantity).map(c => c.id) }
                },
                data: {
                  currentStatus: CylinderStatus.EMPTY,
                  location: 'Store - Ready for Refill'
                }
              });
              console.log(`[B2C] Returned ${securityItem.quantity} ${cylinderType} cylinders to inventory as EMPTY`);
            } else {
              // If not enough found with customer, create new empty cylinders
              const cylindersToCreate = securityItem.quantity - cylindersWithCustomer.length;
              if (cylindersWithCustomer.length > 0) {
                await tx.cylinder.updateMany({
                  where: {
                    id: { in: cylindersWithCustomer.map(c => c.id) }
                  },
                  data: {
                    currentStatus: CylinderStatus.EMPTY,
                    location: 'Store - Ready for Refill'
                  }
                });
              }

              const parsed = securityItem.cylinderVariantKey
                ? parseCylinderVariantKey(securityItem.cylinderVariantKey)
                : null;
              const capDecimal =
                parsed?.capacity ?? getCapacityFromTypeString(cylinderType);
              const typeNameCreated =
                parsed?.normalizedTypeNameLower &&
                  parsed.normalizedTypeNameLower !== 'null'
                  ? parsed.normalizedTypeNameLower.replace(/\b\w/g, (c) => c.toUpperCase())
                  : null;

              // Create new cylinders for the remaining quantity (region-scoped)
              const initialCylinderCount = await tx.cylinder.count();
              for (let i = 0; i < cylindersToCreate; i++) {
                const code = `CYL${String(initialCylinderCount + 1 + i).padStart(3, '0')}`;
                await tx.cylinder.create({
                  data: {
                    code,
                    cylinderType: cylinderType,
                    ...(typeNameCreated ? { typeName: typeNameCreated } : {}),
                    capacity: capDecimal,
                    currentStatus: CylinderStatus.EMPTY,
                    location: 'Store - Ready for Refill',
                    ...(regionId ? { regionId } : {}),
                  },
                });
              }
              console.log(`[B2C] Returned ${securityItem.quantity} empty ${cylinderType} cylinders to inventory (${cylindersWithCustomer.length} updated, ${cylindersToCreate} created)`);
            }
          }
        }
      }

      // 3. Deduct accessories from inventory using professional inventory deduction service (same as B2B)
      if (accessoryItems.length > 0) {
        console.log('🔄 Processing accessories inventory deduction for B2C...');

        // Convert accessory items to the format expected by InventoryDeductionService
        const accessorySaleItems: AccessorySaleItem[] = accessoryItems
          .filter((item: TransactionAccessoryItem) => item.quantity > 0)
          .map((item: TransactionAccessoryItem) => {
            // Parse category and itemType from itemName (format: "Category - ItemType")
            const parts = (item.itemName || '').split(' - ');
            const category = parts[0] || item.category || 'Unknown';
            const itemType = parts[1] || item.itemType || 'Unknown';

            return {
              category: category,
              itemType: itemType,
              quantity: item.quantity,
              pricePerItem: item.pricePerItem,
              totalPrice: item.totalPrice || 0,
              // Vaporizer-specific fields
              isVaporizer: item.isVaporizer || false,
              usagePrice: item.usagePrice || 0,
              sellingPrice: item.sellingPrice || 0,
              costPerPiece: item.costPerPiece || item.costPrice || 0
            };
          });

        if (accessorySaleItems.length > 0) {
          // Log vaporizer pricing information if present
          const vaporizerItems = accessorySaleItems.filter((item: AccessorySaleItem) => item.isVaporizer);
          if (vaporizerItems.length > 0) {
            console.log('🌫️ Processing vaporizer items:');
            vaporizerItems.forEach((item: AccessorySaleItem) => {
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
          console.log('✅ B2C accessories inventory deduction completed successfully');
        }
      }

      // ===== END INVENTORY INTEGRATION =====

      // Update transaction with final actualProfit including security return deductions
      const finalActualProfit = actualProfit + calculatedSecurityReturnProfit;
      await tx.b2CTransaction.update({
        where: { id: newTransaction.id },
        data: {
          actualProfit: finalActualProfit
        }
      });

      // Update customer's actual profit margin
      // Profit = (Selling Price - Cost Price) for all items + Security Deductions + Delivery Profit
      await tx.b2CCustomer.update({
        where: { id: customerId },
        data: {
          totalProfit: {
            increment: finalActualProfit // Actual profit margin, including security return deductions
          }
        }
      });

      return newTransaction;
    });

    // ---- Post-commit side effects: activity log + super-admin notifications ----
    try {
      const customerName = customer?.name || 'B2C Customer';
      const link = `/customers/b2c/${customerId}?tx=${transaction.id}`;

      const activity = formatB2cTransactionActivity({
        customerName,
        billSno,
        finalAmount,
        totalAmount,
        discountAmount,
        deliveryCharges: deliveryChargeAmount,
        paymentMethod: methodKey,
        gasItems: gasItems as TransactionGasItem[],
        securityItems: securityItems as TransactionSecurityItem[],
        accessoryItems: accessoryItems as TransactionAccessoryItem[],
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.B2C_TRANSACTION_CREATED,
        entityType: 'B2C_TRANSACTION',
        entityId: transaction.id,
        details: activity.details,
        link,
        regionId,
        metadata: {
          customerId,
          customerName,
          billSno,
          totalAmount: Number(totalAmount),
          finalAmount: Number(finalAmount),
          paymentMethod: methodKey,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: activity.actionLabel ? `New B2C ${activity.actionLabel}` : 'New B2C transaction',
        message: `${session.user.name || session.user.email} recorded a B2C ${activity.actionLabel || 'transaction'} of Rs ${Number(finalAmount).toLocaleString()} for ${customerName} (Bill #${billSno}).${activity.itemSummary ? ` ${activity.itemSummary}.` : ''}`,
        link,
        priority: 'MEDIUM',
        regionId,
        metadata: {
          domain: 'B2C_TRANSACTION',
          transactionId: transaction.id,
          customerId,
          customerName,
          billSno,
          finalAmount: Number(finalAmount),
          cylinderSummary: activity.itemSummary || null,
        },
      });

      // Low-stock checks
      const cylinderTypesAffected = [
        ...gasItems
          .map((g: TransactionGasItem) => ({ cylinderType: g.cylinderType, cylinderVariantKey: g.cylinderVariantKey ?? null }))
          .filter((x: any) => x.cylinderType),
        ...securityItems
          .map((s: TransactionSecurityItem) => ({ cylinderType: s.cylinderType, cylinderVariantKey: s.cylinderVariantKey ?? null }))
          .filter((x: any) => x.cylinderType),
      ];
      if (cylinderTypesAffected.length > 0) {
        await checkAllCylinderTypesForLowStock(cylinderTypesAffected, regionId);
      }

      if (accessoryItems.length > 0) {
        const accessoriesForCheck = accessoryItems
          .filter((a: TransactionAccessoryItem) => (a.quantity ?? 0) > 0)
          .map((a: TransactionAccessoryItem) => {
            const itemName = a.itemName || '';
            const [category, ...rest] = itemName.split(' - ');
            return {
              category: (category || a.category || '').trim(),
              itemType: (rest.join(' - ') || a.itemType || category || '').trim(),
            };
          })
          .filter((it: { category: string; itemType: string }) => it.category && it.itemType);
        if (accessoriesForCheck.length > 0) {
          await checkAccessoriesForLowStock(accessoriesForCheck, regionId);
        }
      }
    } catch (sideEffectError) {
      console.error('B2C transaction post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json(transaction, { status: 201 });

  } catch (error) {
    console.error('Error creating B2C transaction:', error);
      if (
        error instanceof Error &&
        (error.message.startsWith('Return amount (') ||
          error.message.startsWith('Insufficient inventory:'))
      ) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      return NextResponse.json(
        { error: 'Failed to create transaction' },
        { status: 500 }
      );
    }
  }
