import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { adoptLegacyB2bCustomerIfNeeded, getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireCustomerAccess, clampLimit } from '@/lib/apiAuth';
import { parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { isOpeningDuesSaleItem, isOpeningDuesTransaction } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import { discountOnce } from '@/lib/b2b-bill-discount';
import { isBalanceDiscountTransaction, balanceDiscountProfitDeduction } from '@/lib/b2b-balance-discount';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { computeB2bLedgerTimeline, normalizeZero } from '@/lib/b2b-ledger-timeline';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireCustomerAccess();
    if (!auth.ok) return auth.response;
    const regionId = getActiveRegionId(request);
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const limit = clampLimit(searchParams.get('limit'), 20);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const { id: customerId } = await params;

    const skip = (page - 1) * limit;

    await adoptLegacyB2bCustomerIfNeeded(customerId, regionId);

    // Get customer details (region-scoped)
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, type: 'B2B', ...regionScopedWhere(regionId) },
      include: { marginCategory: true },
    });

    if (!customer) {
      return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    }

    // Lean full timeline for running balance + lifetime in/out (no line items).
    const leanTransactions = await prisma.b2BTransaction.findMany({
      where: { customerId },
      select: {
        id: true,
        transactionType: true,
        billSno: true,
        customerId: true,
        date: true,
        time: true,
        totalAmount: true,
        discountAmount: true,
        paidAmount: true,
        unpaidAmount: true,
        paymentMethod: true,
        paymentStatus: true,
        paymentReference: true,
        notes: true,
        createdBy: true,
        createdAt: true,
        voided: true,
        voidedBy: true,
        voidedAt: true,
        voidReason: true,
        regionId: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const timeline = computeB2bLedgerTimeline(leanTransactions, { startDate, endDate });
    const displayTransactions = timeline.filteredNewestFirst;
    const isFiltered = timeline.hasStartDate || timeline.hasEndDate;
    const summaryTransactions = isFiltered ? timeline.filteredChronological : leanTransactions;

    // Totals & profit scoped to the active date filter (or lifetime when unfiltered).
    let totalIn = 0;
    let totalOut = 0;
    let totalProfit = 0;

    summaryTransactions.forEach((transaction) => {
      if (transaction.voided) return;
      const totalAmount = parseFloat(transaction.totalAmount.toString());
      switch (transaction.transactionType) {
        case 'SALE':
          if (isOpeningDuesTransaction(transaction)) break;
          totalOut += totalAmount;
          if (transaction.paidAmount) {
            totalIn += parseFloat(transaction.paidAmount.toString());
          }
          break;
        case 'PAYMENT':
        case 'BUYBACK':
        case 'ADJUSTMENT':
        case 'CREDIT_NOTE':
          totalIn += totalAmount;
          break;
      }
    });

    const saleTxIds = summaryTransactions
      .filter((t) => !t.voided && t.transactionType === 'SALE')
      .map((t) => t.id);

    const saleItems = isFiltered
      ? saleTxIds.length > 0
        ? await prisma.b2BTransactionItem.findMany({
            where: { transactionId: { in: saleTxIds } },
            select: {
              quantity: true,
              pricePerItem: true,
              costPrice: true,
              cylinderType: true,
              cylinderVariantKey: true,
              returnedCondition: true,
              remainingKg: true,
              buybackRate: true,
              transaction: {
                select: {
                  id: true,
                  notes: true,
                  paymentReference: true,
                  totalAmount: true,
                  discountAmount: true,
                  transactionType: true,
                },
              },
            },
          })
        : []
      : await prisma.b2BTransactionItem.findMany({
          where: {
            transaction: {
              customerId,
              voided: false,
              transactionType: 'SALE',
            },
          },
          select: {
            quantity: true,
            pricePerItem: true,
            costPrice: true,
            cylinderType: true,
            cylinderVariantKey: true,
            returnedCondition: true,
            remainingKg: true,
            buybackRate: true,
            transaction: {
              select: {
                id: true,
                notes: true,
                paymentReference: true,
                totalAmount: true,
                discountAmount: true,
                transactionType: true,
              },
            },
          },
        });

    const profitDiscountSeen = new Set<string>();
    saleItems.forEach((item) => {
      if (isOpeningDuesSaleItem(item.transaction, item)) return;
      if (isB2bReturnOrBuybackLine(item)) return;
      totalProfit -= discountOnce(
        profitDiscountSeen,
        item.transaction.id,
        item.transaction.discountAmount
      );
      if (item.cylinderType) {
        let capacity = 15;
        const parsedVk = item.cylinderVariantKey
          ? parseCylinderVariantKey(item.cylinderVariantKey)
          : null;
        if (
          parsedVk?.capacity !== null &&
          parsedVk?.capacity !== undefined &&
          Number.isFinite(parsedVk.capacity)
        ) {
          capacity = parsedVk.capacity;
        } else {
          const fromType = getCapacityFromTypeString(item.cylinderType);
          if (fromType > 0) capacity = fromType;
        }
        const quantity = parseFloat(item.quantity.toString());
        const sellingPrice = parseFloat(item.pricePerItem.toString()) || 0;
        const costPrice = item.costPrice ? parseFloat(item.costPrice.toString()) : 0;
        const marginPerKg = customer.marginCategory
          ? parseFloat(customer.marginCategory.marginPerKg.toString())
          : 0;
        totalProfit += calculateGasLineProfit({
          pricePerItem: sellingPrice,
          quantity,
          costPrice,
          capacityKg: capacity,
          marginPerKg,
        });
      } else {
        const sellingPrice = parseFloat(item.pricePerItem.toString()) || 0;
        let costPrice = item.costPrice ? parseFloat(item.costPrice.toString()) : 0;
        if (costPrice === 0 && sellingPrice > 0) {
          totalProfit += sellingPrice * 0.2 * parseFloat(item.quantity.toString());
        } else {
          totalProfit += (sellingPrice - costPrice) * parseFloat(item.quantity.toString());
        }
      }
    });

    summaryTransactions.forEach((transaction) => {
      if (transaction.voided) return;
      if (!isBalanceDiscountTransaction(transaction)) return;
      totalProfit -= balanceDiscountProfitDeduction(transaction.totalAmount);
    });

    const netBalance = isFiltered
      ? normalizeZero(-timeline.closingBalance)
      : normalizeZero(-customer.ledgerBalance.toNumber());

    const pageLean = displayTransactions.slice(skip, skip + limit);
    const pageIds = pageLean.map((t) => t.id);
    const pageFull =
      pageIds.length > 0
        ? await prisma.b2BTransaction.findMany({
            where: { id: { in: pageIds } },
            include: { items: true },
          })
        : [];
    const fullById = new Map(pageFull.map((t) => [t.id, t]));
    const paginatedTransactions = pageLean.map((lean) => {
      const full = fullById.get(lean.id);
      return {
        ...(full || lean),
        runningBalance: lean.runningBalance,
        balanceImpact: lean.balanceImpact,
      };
    });

    const total = timeline.filteredChronological.length;
    const pages = Math.ceil(total / limit);

    return NextResponse.json({
      customer,
      transactions: paginatedTransactions,
      summary: {
        netBalance,
        totalIn: normalizeZero(totalIn),
        totalOut: normalizeZero(totalOut),
        totalProfit: normalizeZero(totalProfit),
        ledgerBalance: customer.ledgerBalance.toNumber(),
        isFiltered,
        hasStartDate: timeline.hasStartDate,
        hasEndDate: timeline.hasEndDate,
        openingBalance: normalizeZero(-timeline.openingBalance),
        periodNetChange: normalizeZero(-timeline.periodBalanceImpact),
        closingBalance: normalizeZero(-timeline.closingBalance),
      },
      pagination: {
        page,
        limit,
        total,
        pages,
      },
    });
  } catch (error) {
    console.error('Error fetching B2B customer ledger:', error);
    return NextResponse.json(
      { error: 'Failed to fetch customer ledger' },
      { status: 500 }
    );
  }
}
