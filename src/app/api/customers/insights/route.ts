import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireAdmin } from '@/lib/apiAuth';
import { resolveFinancialPeriod } from '@/lib/financial-period';
import { parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { isOpeningDuesSaleItem, isOpeningDuesTransaction } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { billDiscountAmount, discountOnce } from '@/lib/b2b-bill-discount';
import {
  balanceDiscountProfitDeduction,
  isBalanceDiscountTransaction,
} from '@/lib/b2b-balance-discount';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import {
  getDailyB2BCustomerActivityAndReturns,
  hasStagnantCylinderHoldings,
  hasStagnantUnpaidBalance,
} from '@/lib/b2b-activity-cache';
import {
  locationBelongsToB2bCustomer,
  prismaB2bCustomerExactLocationClauses,
} from '@/lib/b2b-customer-cylinder-location';
import {
  scoreAllCustomers,
  type CustomerRawMetrics,
  type CustomerValueTier,
} from '@/lib/customer-value-scoring';

export const dynamic = 'force-dynamic';

function lineCapacityKg(
  cylinderType: string | null | undefined,
  cylinderVariantKey?: string | null,
): number {
  if (!cylinderType) return 0;
  const parsed = cylinderVariantKey ? parseCylinderVariantKey(cylinderVariantKey) : null;
  if (parsed?.capacity != null && Number.isFinite(parsed.capacity) && parsed.capacity > 0) {
    return parsed.capacity;
  }
  const fromType = getCapacityFromTypeString(cylinderType);
  if (fromType > 0) return fromType;
  const match = cylinderType.match(/(\d+)(?:_(\d+))?/);
  if (match) {
    return match[2] ? parseFloat(`${match[1]}.${match[2]}`) : parseFloat(match[1]);
  }
  return 0;
}

function diffDays(fromMs: number, toMs: number): number {
  return Math.max(0, Math.floor((toMs - fromMs) / (24 * 60 * 60 * 1000)));
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const isSuperAdmin = auth.session.user.role === 'SUPER_ADMIN';
    const regionId = getActiveRegionId(request);
    const regionScope = regionScopedWhere(regionId);
    const txRegionScope = regionId ? { regionId } : {};

    const { searchParams } = new URL(request.url);
    const resolved = resolveFinancialPeriod({
      period: searchParams.get('period'),
      date: searchParams.get('date'),
      month: searchParams.get('month'),
      year: searchParams.get('year'),
    });
    const { startDate, endDate, period, label } = resolved;

    const b2bTxDateFilter = period === 'all' ? {} : { date: { gte: startDate, lte: endDate } };
    const b2cTxDateFilter = period === 'all' ? {} : { date: { gte: startDate, lte: endDate } };

    const [
      b2bCustomers,
      b2cCustomers,
      b2bTxs,
      b2cTxs,
      b2bLastTxGroups,
      b2bLastPaymentGroups,
      b2bLastReturnGroups,
      b2cLastTxGroups,
      activitySets,
      activeRegion,
    ] = await Promise.all([
      prisma.customer.findMany({
        where: { type: 'B2B', isActive: true, isArchived: false, ...regionScope },
        select: {
          id: true,
          name: true,
          contactPerson: true,
          phone: true,
          creditLimit: true,
          paymentTermsDays: true,
          ledgerBalance: true,
          domestic118kgDue: true,
          standard15kgDue: true,
          commercial454kgDue: true,
          createdAt: true,
          marginCategory: { select: { marginPerKg: true } },
        },
      }),
      prisma.b2CCustomer.findMany({
        where: { isArchived: false, ...regionScope },
        select: {
          id: true,
          name: true,
          phone: true,
          createdAt: true,
          cylinderHoldings: {
            where: { isReturned: false },
            select: { quantity: true, securityAmount: true },
          },
        },
      }),
      prisma.b2BTransaction.findMany({
        where: { voided: false, ...b2bTxDateFilter, ...txRegionScope },
        select: {
          id: true,
          customerId: true,
          transactionType: true,
          date: true,
          totalAmount: true,
          discountAmount: true,
          paidAmount: true,
          notes: true,
          paymentReference: true,
          items: {
            select: {
              quantity: true,
              pricePerItem: true,
              totalPrice: true,
              costPrice: true,
              cylinderType: true,
              cylinderVariantKey: true,
              returnedCondition: true,
              remainingKg: true,
              buybackRate: true,
            },
          },
        },
      }),
      prisma.b2CTransaction.findMany({
        where: { voided: false, ...b2cTxDateFilter, ...txRegionScope },
        select: {
          id: true,
          customerId: true,
          date: true,
          finalAmount: true,
          discountAmount: true,
          actualProfit: true,
          gasItems: {
            select: {
              cylinderType: true,
              cylinderVariantKey: true,
              quantity: true,
              refillSwapQuantity: true,
            },
          },
          securityItems: {
            select: {
              quantity: true,
              totalPrice: true,
              isReturn: true,
            },
          },
          accessoryItems: {
            select: {
              quantity: true,
            },
          },
        },
      }),
      prisma.b2BTransaction.groupBy({
        by: ['customerId'],
        where: { voided: false, ...txRegionScope },
        _max: { date: true },
      }),
      prisma.b2BTransaction.groupBy({
        by: ['customerId'],
        where: {
          voided: false,
          ...txRegionScope,
          OR: [
            { transactionType: { in: ['PAYMENT', 'BUYBACK', 'ADJUSTMENT', 'CREDIT_NOTE'] } },
            { transactionType: 'SALE', paidAmount: { gt: 0 } },
          ],
        },
        _max: { date: true },
      }),
      prisma.b2BTransaction.groupBy({
        by: ['customerId'],
        where: {
          voided: false,
          ...txRegionScope,
          OR: [
            { transactionType: { in: ['RETURN_EMPTY', 'BUYBACK'] } },
            { items: { some: { returnedCondition: { not: null } } } },
          ],
        },
        _max: { date: true },
      }),
      prisma.b2CTransaction.groupBy({
        by: ['customerId'],
        where: { voided: false, ...txRegionScope },
        _max: { date: true },
      }),
      getDailyB2BCustomerActivityAndReturns(regionId),
      regionId
        ? prisma.region.findUnique({ where: { id: regionId }, select: { name: true } })
        : Promise.resolve(null),
    ]);

    // Live B2B cylinder holdings from physical stock (same logic as /api/customers/b2b)
    const b2bHoldingsMap = new Map<string, number>();
    if (b2bCustomers.length > 0) {
      const b2bIds = b2bCustomers.map((c) => c.id);
      const idMatches = b2bIds.map((id) => ({ location: { contains: id } }));
      const locationMatches = b2bCustomers.flatMap((c) =>
        prismaB2bCustomerExactLocationClauses(c.name),
      );
      const assignedCylinders = await prisma.cylinder.findMany({
        where: {
          currentStatus: 'WITH_CUSTOMER',
          ...regionScope,
          OR: [
            { cylinderRentals: { some: { customerId: { in: b2bIds }, status: 'ACTIVE' } } },
            { heldByCustomerId: { in: b2bIds } },
            ...idMatches,
            ...locationMatches,
          ],
        },
        select: {
          heldByCustomerId: true,
          location: true,
          cylinderRentals: { where: { status: 'ACTIVE' }, select: { customerId: true } },
        },
      });
      const b2bIdSet = new Set(b2bIds);
      for (const cyl of assignedCylinders) {
        let holderId =
          cyl.heldByCustomerId && b2bIdSet.has(cyl.heldByCustomerId)
            ? cyl.heldByCustomerId
            : cyl.cylinderRentals.find((r) => b2bIdSet.has(r.customerId))?.customerId;
        if (!holderId) {
          const found = b2bCustomers.find((c) => locationBelongsToB2bCustomer(cyl.location, c));
          if (found) holderId = found.id;
        }
        if (holderId) {
          b2bHoldingsMap.set(holderId, (b2bHoldingsMap.get(holderId) ?? 0) + 1);
        }
      }
    }

    const nowMs = Date.now();

    // Index latest transaction dates across ALL history for accurate recency
    const b2bLastTxMap = new Map<string, Date>();
    for (const g of b2bLastTxGroups) {
      if (g._max.date) b2bLastTxMap.set(g.customerId, g._max.date);
    }
    const b2bLastPaymentMap = new Map<string, Date>();
    for (const g of b2bLastPaymentGroups) {
      if (g._max.date) b2bLastPaymentMap.set(g.customerId, g._max.date);
    }
    const b2bLastReturnMap = new Map<string, Date>();
    for (const g of b2bLastReturnGroups) {
      if (g._max.date) b2bLastReturnMap.set(g.customerId, g._max.date);
    }
    const b2cLastTxMap = new Map<string, Date>();
    for (const g of b2cLastTxGroups) {
      if (g._max.date) b2cLastTxMap.set(g.customerId, g._max.date);
    }

    // Aggregate B2B metrics per customer in the selected period
    type Agg = {
      totalOut: number;
      totalIn: number;
      realizedProfit: number;
      discountsGiven: number;
      cylindersDelivered: number;
      cylindersReturned: number;
      totalKgDelivered: number;
      buybackCount: number;
      securityReturnedCount: number;
      orderCount: number;
    };
    const emptyAgg = (): Agg => ({
      totalOut: 0,
      totalIn: 0,
      realizedProfit: 0,
      discountsGiven: 0,
      cylindersDelivered: 0,
      cylindersReturned: 0,
      totalKgDelivered: 0,
      buybackCount: 0,
      securityReturnedCount: 0,
      orderCount: 0,
    });

    const b2bMarginMap = new Map<string, number>();
    for (const c of b2bCustomers) {
      b2bMarginMap.set(c.id, Number(c.marginCategory?.marginPerKg || 0));
    }

    const b2bAggMap = new Map<string, Agg>();
    const b2bDiscountSeen = new Set<string>();

    for (const tx of b2bTxs) {
      let agg = b2bAggMap.get(tx.customerId);
      if (!agg) {
        agg = emptyAgg();
        b2bAggMap.set(tx.customerId, agg);
      }

      const amount = Number(tx.totalAmount || 0);
      const marginPerKg = b2bMarginMap.get(tx.customerId) ?? 0;

      if (tx.transactionType === 'SALE') {
        if (!isOpeningDuesTransaction(tx)) {
          agg.totalOut += amount;
          if (tx.paidAmount) {
            agg.totalIn += Number(tx.paidAmount || 0);
          }
          agg.orderCount += 1;
        }
        const billDisc = billDiscountAmount(tx.discountAmount);
        if (billDisc > 0 && !isOpeningDuesTransaction(tx)) {
          agg.discountsGiven += billDisc;
        }

        const txHasExplicitBuyback = tx.items.some(
          (i) => Number(i.remainingKg || 0) > 0 || i.buybackRate !== null,
        );
        for (const item of tx.items) {
          if (isOpeningDuesSaleItem(tx, item)) continue;
          const qty = Number(item.quantity || 0);
          if (qty <= 0) continue;

          if (isB2bReturnOrBuybackLine(item)) {
            if (item.cylinderType) {
              agg.cylindersReturned += qty;
              if (
                Number(item.remainingKg || 0) > 0 ||
                item.buybackRate !== null ||
                txHasExplicitBuyback
              ) {
                if (Number(item.remainingKg || 0) > 0 || item.buybackRate !== null) {
                  agg.buybackCount += qty;
                }
              }
            }
            continue;
          }

          agg.realizedProfit -= discountOnce(b2bDiscountSeen, tx.id, tx.discountAmount);

          if (item.cylinderType) {
            const cap = lineCapacityKg(item.cylinderType, item.cylinderVariantKey);
            agg.cylindersDelivered += qty;
            agg.totalKgDelivered += qty * cap;
            agg.realizedProfit += calculateGasLineProfit({
              pricePerItem: Number(item.pricePerItem || 0),
              quantity: qty,
              costPrice: Number(item.costPrice || 0),
              capacityKg: cap,
              marginPerKg,
            });
          } else {
            const costPrice = Number(item.costPrice || 0);
            if (costPrice > 0) {
              agg.realizedProfit += Number(item.totalPrice || 0) - costPrice * qty;
            } else {
              agg.realizedProfit += Number(item.totalPrice || 0) * 0.2;
            }
          }
        }
      } else if (tx.transactionType === 'PAYMENT' || tx.transactionType === 'CREDIT_NOTE') {
        agg.totalIn += amount;
      } else if (tx.transactionType === 'ADJUSTMENT') {
        if (isBalanceDiscountTransaction(tx)) {
          agg.discountsGiven += amount;
          agg.realizedProfit -= balanceDiscountProfitDeduction(amount);
        }
        agg.totalIn += amount;
      } else if (tx.transactionType === 'BUYBACK' || tx.transactionType === 'RETURN_EMPTY') {
        if (tx.transactionType === 'BUYBACK') {
          agg.totalIn += amount;
        }
        const txHasExplicitBuyback = tx.items.some(
          (i) => Number(i.remainingKg || 0) > 0 || i.buybackRate !== null,
        );
        for (const item of tx.items) {
          if (!item.cylinderType) continue;
          const qty = Number(item.quantity || 0);
          if (qty <= 0) continue;
          agg.cylindersReturned += qty;
          const isBuyback =
            Number(item.remainingKg || 0) > 0 ||
            item.buybackRate !== null ||
            (tx.transactionType === 'BUYBACK' && !txHasExplicitBuyback);
          if (isBuyback) agg.buybackCount += qty;
        }
      }
    }

    // Aggregate B2C metrics per customer in the selected period
    const b2cAggMap = new Map<string, Agg>();
    for (const tx of b2cTxs) {
      let agg = b2cAggMap.get(tx.customerId);
      if (!agg) {
        agg = emptyAgg();
        b2cAggMap.set(tx.customerId, agg);
      }

      let securityTotal = 0;
      for (const s of tx.securityItems) {
        securityTotal += Number(s.totalPrice || 0);
        if (s.isReturn) {
          const sq = Number(s.quantity || 0);
          agg.cylindersReturned += sq;
          agg.securityReturnedCount += sq;
        }
      }

      const salesAmount = Math.max(0, Number(tx.finalAmount || 0) - securityTotal);
      agg.totalOut += salesAmount;
      agg.totalIn += salesAmount;
      agg.realizedProfit += Number(tx.actualProfit || 0);
      agg.discountsGiven += Number(tx.discountAmount || 0);

      for (const g of tx.gasItems) {
        const qty = Number(g.quantity || 0);
        if (qty > 0) {
          agg.cylindersDelivered += qty;
          agg.totalKgDelivered += qty * lineCapacityKg(g.cylinderType, g.cylinderVariantKey);
        }
        const swapQty = Number(g.refillSwapQuantity || 0);
        if (swapQty > 0) {
          agg.cylindersReturned += swapQty;
        }
      }

      if (tx.gasItems.length > 0 || tx.accessoryItems.length > 0) {
        agg.orderCount += 1;
      }
    }

    const rawMetrics: CustomerRawMetrics[] = [];

    for (const c of b2bCustomers) {
      const agg = b2bAggMap.get(c.id) ?? emptyAgg();
      const bal = Number(c.ledgerBalance || 0);
      const receivables = bal > 0 ? bal : 0;
      const advanceCredit = bal < 0 ? Math.abs(bal) : 0;
      const liveHeld = b2bHoldingsMap.get(c.id) ?? 0;
      const fallbackDues =
        (c.domestic118kgDue || 0) + (c.standard15kgDue || 0) + (c.commercial454kgDue || 0);
      const holdings = liveHeld > 0 ? liveHeld : Math.max(0, fallbackDues);
      const lastDate = b2bLastTxMap.get(c.id) ?? null;
      const termsDays = Math.max(14, Number(c.paymentTermsDays) || 30);
      const lastPayDate = b2bLastPaymentMap.get(c.id) ?? null;
      const daysSinceLastPayment = lastPayDate ? diffDays(lastPayDate.getTime(), nowMs) : null;
      const lastRetDate = b2bLastReturnMap.get(c.id) ?? null;
      const daysSinceLastReturn = lastRetDate ? diffDays(lastRetDate.getTime(), nowMs) : null;
      const stagnantDebt7d = hasStagnantUnpaidBalance(c.id, c.ledgerBalance, activitySets, c.createdAt);
      const stagnantHoldings7d = hasStagnantCylinderHoldings(c.id, holdings > 0, activitySets);
      const accountAgeDays = diffDays(c.createdAt.getTime(), nowMs);
      const debtOverdue =
        receivables > 0 &&
        stagnantDebt7d &&
        (daysSinceLastPayment !== null
          ? daysSinceLastPayment > termsDays
          : accountAgeDays > termsDays);
      const holdingsOverdue =
        holdings > 0 &&
        stagnantHoldings7d &&
        (daysSinceLastReturn !== null ? daysSinceLastReturn > 30 : accountAgeDays > 30);

      rawMetrics.push({
        id: c.id,
        name: c.name,
        cohort: 'B2B',
        contactPerson: c.contactPerson,
        phone: c.phone,
        createdAt: c.createdAt.toISOString(),
        receivables: Math.round(receivables),
        advanceCredit: Math.round(advanceCredit),
        creditLimit: c.creditLimit != null ? Number(c.creditLimit) : null,
        totalOut: Math.round(agg.totalOut),
        totalIn: Math.round(agg.totalIn),
        realizedProfit: Math.round(agg.realizedProfit),
        discountsGiven: Math.round(agg.discountsGiven),
        cylindersDelivered: Math.round(agg.cylindersDelivered * 100) / 100,
        cylindersReturned: Math.round(agg.cylindersReturned * 100) / 100,
        totalKgDelivered: Math.round(agg.totalKgDelivered * 10) / 10,
        buybackCount: Math.round(agg.buybackCount),
        securityReturnedCount: 0,
        holdings,
        securityHeldAmount: 0,
        orderCount: agg.orderCount,
        lastActivityAt: lastDate ? lastDate.toISOString() : null,
        daysSinceLastActivity: lastDate ? diffDays(lastDate.getTime(), nowMs) : null,
        accountAgeDays,
        stagnantDebt: stagnantDebt7d,
        stagnantHoldings: stagnantHoldings7d,
        paymentTermsDays: termsDays,
        daysSinceLastPayment,
        daysSinceLastReturn,
        debtOverdue,
        holdingsOverdue,
      });
    }

    for (const c of b2cCustomers) {
      const agg = b2cAggMap.get(c.id) ?? emptyAgg();
      const holdings = c.cylinderHoldings.reduce((s, h) => s + (h.quantity || 0), 0);
      const securityHeldAmount = c.cylinderHoldings.reduce(
        (s, h) => s + (h.quantity || 0) * Number(h.securityAmount || 0),
        0,
      );
      const lastDate = b2cLastTxMap.get(c.id) ?? null;

      rawMetrics.push({
        id: c.id,
        name: c.name,
        cohort: 'B2C',
        contactPerson: c.name,
        phone: c.phone,
        createdAt: c.createdAt.toISOString(),
        receivables: 0,
        advanceCredit: 0,
        creditLimit: null,
        totalOut: Math.round(agg.totalOut),
        totalIn: Math.round(agg.totalIn),
        realizedProfit: Math.round(agg.realizedProfit),
        discountsGiven: Math.round(agg.discountsGiven),
        cylindersDelivered: Math.round(agg.cylindersDelivered * 100) / 100,
        cylindersReturned: Math.round(agg.cylindersReturned * 100) / 100,
        totalKgDelivered: Math.round(agg.totalKgDelivered * 10) / 10,
        buybackCount: 0,
        securityReturnedCount: Math.round(agg.securityReturnedCount),
        holdings,
        securityHeldAmount: Math.round(securityHeldAmount),
        orderCount: agg.orderCount,
        lastActivityAt: lastDate ? lastDate.toISOString() : null,
        daysSinceLastActivity: lastDate ? diffDays(lastDate.getTime(), nowMs) : null,
        accountAgeDays: diffDays(c.createdAt.getTime(), nowMs),
        stagnantDebt: false,
        stagnantHoldings: false,
        paymentTermsDays: null,
        daysSinceLastPayment: null,
        daysSinceLastReturn: null,
        debtOverdue: false,
        holdingsOverdue: false,
      });
    }

    const scored = scoreAllCustomers(rawMetrics);

    const byTier: Record<CustomerValueTier, number> = {
      VIP: 0,
      CORE: 0,
      AT_RISK: 0,
      LOW_PRIORITY: 0,
      NEW: 0,
    };
    let atRiskReceivables = 0;
    let vipTotalIn = 0;
    let totalOut = 0;
    let totalIn = 0;
    let totalReceivables = 0;
    let totalDelivered = 0;
    let totalReturned = 0;
    let totalHoldings = 0;

    for (const c of scored) {
      byTier[c.tier] += 1;
      if (c.tier === 'AT_RISK') atRiskReceivables += c.receivables;
      if (c.tier === 'VIP') vipTotalIn += c.totalIn;
      totalOut += c.totalOut;
      totalIn += c.totalIn;
      totalReceivables += c.receivables;
      totalDelivered += c.cylindersDelivered;
      totalReturned += c.cylindersReturned;
      totalHoldings += c.holdings;
    }

    const summary = {
      totalCustomers: scored.length,
      b2bCount: b2bCustomers.length,
      b2cCount: b2cCustomers.length,
      byTier,
      atRiskReceivables,
      vipRevenueSharePct: totalIn > 0 ? Math.round((vipTotalIn / totalIn) * 100) : 0,
      totalOut,
      totalIn,
      totalReceivables,
      totalDelivered,
      totalReturned,
      totalHoldings,
    };

    const customers = scored.map((c) => ({
      ...c,
      realizedProfit: isSuperAdmin ? c.realizedProfit : null,
    }));

    return NextResponse.json({
      period,
      label,
      branchName: activeRegion?.name || null,
      canViewProfit: isSuperAdmin,
      summary,
      customers,
    });
  } catch (error) {
    console.error('Error computing customer insights:', error);
    return NextResponse.json(
      { error: 'Failed to compute customer insights' },
      { status: 500 },
    );
  }
}

