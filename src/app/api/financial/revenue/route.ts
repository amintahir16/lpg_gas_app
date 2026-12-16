import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireSuperAdmin } from '@/lib/apiAuth';
import { buildPaymentMethodTotals } from '@/lib/payment-methods';
import {
    getFinancialChartBuckets,
    getFinancialChartRange,
    findChartBucketIndex,
    resolveFinancialPeriod,
} from '@/lib/financial-period';
import { isOpeningDuesSaleItem } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { billDiscountAmount, discountOnce } from '@/lib/b2b-bill-discount';
import {
    b2bBalanceDiscountLineItem,
    b2bBalanceDiscountWhere,
    balanceDiscountRupees,
    sumBalanceDiscountRupees,
} from '@/lib/b2b-balance-discount';
import { safeLooseGasQuery } from '@/lib/loose-gas-pricing';

export async function GET(request: NextRequest) {
    try {
        const auth = await requireSuperAdmin();
        if (!auth.ok) return auth.response;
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
        const { startDate, endDate, period, month, year, date, label } = resolved;

        const [b2cGasItems, b2cAccessoryItems, b2bItems, b2bPaidSales, b2bPaymentTxs, b2cPayments, b2bBalanceDiscounts, looseGasPeriodSales] = await Promise.all([
            prisma.b2CTransactionGasItem.findMany({
                where: {
                    transaction: {
                        date: { gte: startDate, lte: endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    cylinderType: true,
                    quantity: true,
                    totalPrice: true,
                    transaction: { select: { id: true, discountAmount: true } },
                },
            }),
            prisma.b2CTransactionAccessoryItem.findMany({
                where: {
                    transaction: {
                        date: { gte: startDate, lte: endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    productName: true,
                    quantity: true,
                    totalPrice: true,
                    transaction: { select: { id: true, discountAmount: true } },
                },
            }),
            prisma.b2BTransactionItem.findMany({
                where: {
                    transaction: {
                        date: { gte: startDate, lte: endDate },
                        voided: false,
                        transactionType: 'SALE',
                        ...txRegionScope,
                    },
                },
                select: {
                    productName: true,
                    cylinderType: true,
                    category: true,
                    quantity: true,
                    pricePerItem: true,
                    totalPrice: true,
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
            }),
            prisma.b2BTransaction.findMany({
                where: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    transactionType: 'SALE',
                    paidAmount: { gt: 0 },
                    paymentMethod: { not: null },
                    ...txRegionScope,
                },
                select: { paidAmount: true, paymentMethod: true },
            }),
            prisma.b2BTransaction.findMany({
                where: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    transactionType: 'PAYMENT',
                    ...txRegionScope,
                },
                select: { totalAmount: true, paidAmount: true, paymentMethod: true },
            }),
            prisma.b2CTransaction.findMany({
                where: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    ...txRegionScope,
                },
                select: {
                    finalAmount: true,
                    totalAmount: true,
                    deliveryCharges: true,
                    discountAmount: true,
                    paymentMethod: true,
                    gasItems: { select: { totalPrice: true } },
                    accessoryItems: { select: { totalPrice: true } },
                    securityItems: { select: { totalPrice: true, isReturn: true } },
                },
            }),
            prisma.b2BTransaction.findMany({
                where: b2bBalanceDiscountWhere({
                    date: { gte: startDate, lte: endDate },
                    ...txRegionScope,
                }),
                select: { totalAmount: true },
            }),
            safeLooseGasQuery(
                'revenue.looseGasPeriod',
                () =>
                    prisma.looseGasSale.findMany({
                        where: {
                            date: { gte: startDate, lte: endDate },
                            voided: false,
                            ...txRegionScope,
                        },
                        select: {
                            quantityKg: true,
                            totalAmount: true,
                            paymentMethod: true,
                        },
                    }),
                []
            ),
        ]);

        const cylinderTypes = await prisma.cylinder.findMany({
            where: regionScopedWhere(regionId),
            distinct: ['cylinderType'],
            select: { cylinderType: true, typeName: true, capacity: true },
        });
        const typeLabels = new Map(
            cylinderTypes.map((ct) => [ct.cylinderType, ct.typeName ? `${ct.typeName} (${ct.capacity}kg)` : ct.cylinderType])
        );

        const cylinderMap = new Map<string, { qty: number; revenue: number }>();
        const accessoryMap = new Map<string, { qty: number; revenue: number }>();

        const b2cDiscountSeen = new Set<string>();
        b2cGasItems.forEach((item) => {
            const key = item.cylinderType;
            const existing = cylinderMap.get(key) || { qty: 0, revenue: 0 };
            existing.qty += item.quantity;
            existing.revenue += Number(item.totalPrice) - discountOnce(
                b2cDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            cylinderMap.set(key, existing);
        });

        const revenueDiscountSeen = new Set<string>();
        b2bItems.forEach((item) => {
            // Opening cylinder dues must not inflate sold qty / revenue
            if (isOpeningDuesSaleItem(item.transaction, item)) return;
            if (isB2bReturnOrBuybackLine(item)) return;

            const qty = Number(item.quantity);
            const revenue = Number(item.totalPrice) - discountOnce(
                revenueDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            if (item.cylinderType) {
                const key = item.cylinderType;
                const existing = cylinderMap.get(key) || { qty: 0, revenue: 0 };
                existing.qty += qty;
                existing.revenue += revenue;
                cylinderMap.set(key, existing);
            } else {
                const key = item.productName || item.category || 'Unknown Accessory';
                const existing = accessoryMap.get(key) || { qty: 0, revenue: 0 };
                existing.qty += qty;
                existing.revenue += revenue;
                accessoryMap.set(key, existing);
            }
        });

        b2cAccessoryItems.forEach((item) => {
            const key = item.productName;
            const existing = accessoryMap.get(key) || { qty: 0, revenue: 0 };
            existing.qty += item.quantity;
            existing.revenue += Number(item.totalPrice) - discountOnce(
                b2cDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            accessoryMap.set(key, existing);
        });

        const cylinders = Array.from(cylinderMap.entries()).map(([type, data]) => ({
            name: typeLabels.get(type) || type,
            type: 'Cylinder',
            rawType: type,
            quantity: data.qty,
            revenue: data.revenue,
        }));

        // B2C security retention (25% kept on return) — same row pattern as profit page,
        // counted as revenue so Total Revenue / Gas Cylinders cards include it.
        const retentionGroups = await prisma.b2CCylinderHolding.groupBy({
            by: ['cylinderType', 'cylinderVariantKey'],
            where: {
                isReturned: true,
                returnDate: { gte: startDate, lte: endDate },
                returnDeduction: { gt: 0 },
                customer: regionScope,
            },
            _sum: {
                returnDeduction: true,
                quantity: true,
            },
        });

        for (const g of retentionGroups) {
            const retentionAmount = Number(g._sum.returnDeduction || 0);
            if (retentionAmount <= 0) continue;

            const typeLabel = typeLabels.get(g.cylinderType) || g.cylinderType;
            cylinders.push({
                name: `${typeLabel} — security return (retained)`,
                type: 'Cylinder',
                rawType: g.cylinderType,
                quantity: Number(g._sum.quantity || 0),
                revenue: retentionAmount,
            });
        }

        const accessories = Array.from(accessoryMap.entries()).map(([name, data]) => ({
            name,
            type: 'Accessory',
            rawType: name,
            quantity: data.qty,
            revenue: data.revenue,
        }));
        const allowanceItem = b2bBalanceDiscountLineItem(sumBalanceDiscountRupees(b2bBalanceDiscounts));
        const looseGasPeriodKg = looseGasPeriodSales.reduce((sum, s) => sum + Number(s.quantityKg || 0), 0);
        const looseGasPeriodRev = looseGasPeriodSales.reduce((sum, s) => sum + Number(s.totalAmount || 0), 0);
        const looseGasItems =
            looseGasPeriodKg > 0 || looseGasPeriodRev > 0
                ? [
                      {
                          name: 'Loose Gas (Warehouse kg Sales)',
                          type: 'LooseGas',
                          rawType: 'LOOSE_GAS',
                          quantity: Math.round(looseGasPeriodKg * 100) / 100,
                          revenue: looseGasPeriodRev,
                      },
                  ]
                : [];

        const b2cCollections: { method: string | null; amount: number }[] = [];
        for (const tx of b2cPayments) {
            const depositAmount = tx.securityItems
                ?.filter((s) => !s.isReturn)
                .reduce((sum, s) => sum + Number(s.totalPrice || 0), 0) || 0;
            const gasAmount = tx.gasItems
                ?.reduce((sum, g) => sum + Number(g.totalPrice || 0), 0) || 0;
            const accAmount = tx.accessoryItems
                ?.reduce((sum, a) => sum + Number(a.totalPrice || 0), 0) || 0;

            const hasLineItems =
                (tx.gasItems?.length || 0) > 0 ||
                (tx.accessoryItems?.length || 0) > 0 ||
                (tx.securityItems?.length || 0) > 0;

            if (hasLineItems) {
                const inAmount = gasAmount + accAmount + depositAmount + Number(tx.deliveryCharges || 0) - billDiscountAmount(tx.discountAmount);
                if (inAmount > 0) {
                    b2cCollections.push({ method: tx.paymentMethod, amount: inAmount });
                }
            } else {
                const fallbackAmount = Number(tx.finalAmount || tx.totalAmount || 0);
                if (fallbackAmount > 0) {
                    b2cCollections.push({ method: tx.paymentMethod, amount: fallbackAmount });
                }
            }
        }

        // Gross collections only — vendor payments / office expenses are netted on Financial page
        const byPaymentMethod = buildPaymentMethodTotals({
            collections: [
                ...b2bPaidSales.map((tx) => ({
                    method: tx.paymentMethod,
                    amount: Number(tx.paidAmount || 0),
                })),
                ...b2bPaymentTxs.map((tx) => ({
                    method: tx.paymentMethod,
                    amount: Number(tx.paidAmount != null ? tx.paidAmount : tx.totalAmount) || 0,
                })),
                ...b2cCollections,
                ...looseGasPeriodSales.map((s) => ({
                    method: s.paymentMethod,
                    amount: Number(s.totalAmount || 0),
                })),
            ],
        });

        // One chart-range fetch + in-memory buckets (same totals as per-bucket queries)
        const chartBuckets = getFinancialChartBuckets(resolved);
        const chartRange = getFinancialChartRange(chartBuckets);
        const [chartB2cGas, chartB2cAcc, chartB2bItems, chartRetentions, chartBalanceDiscounts, chartLooseGasSales] = await Promise.all([
            prisma.b2CTransactionGasItem.findMany({
                where: {
                    transaction: {
                        date: { gte: chartRange.startDate, lte: chartRange.endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    totalPrice: true,
                    transaction: { select: { id: true, date: true, discountAmount: true } },
                },
            }),
            prisma.b2CTransactionAccessoryItem.findMany({
                where: {
                    transaction: {
                        date: { gte: chartRange.startDate, lte: chartRange.endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    totalPrice: true,
                    transaction: { select: { id: true, date: true, discountAmount: true } },
                },
            }),
            prisma.b2BTransactionItem.findMany({
                where: {
                    transaction: {
                        date: { gte: chartRange.startDate, lte: chartRange.endDate },
                        voided: false,
                        transactionType: 'SALE',
                        ...txRegionScope,
                    },
                },
                select: {
                    cylinderType: true,
                    totalPrice: true,
                    returnedCondition: true,
                    remainingKg: true,
                    buybackRate: true,
                    transaction: {
                        select: {
                            id: true,
                            date: true,
                            notes: true,
                            paymentReference: true,
                            totalAmount: true,
                            discountAmount: true,
                            transactionType: true,
                        },
                    },
                },
            }),
            prisma.b2CCylinderHolding.findMany({
                where: {
                    isReturned: true,
                    returnDate: { gte: chartRange.startDate, lte: chartRange.endDate },
                    returnDeduction: { gt: 0 },
                    customer: regionScope,
                },
                select: { returnDeduction: true, returnDate: true },
            }),
            prisma.b2BTransaction.findMany({
                where: b2bBalanceDiscountWhere({
                    date: { gte: chartRange.startDate, lte: chartRange.endDate },
                    ...txRegionScope,
                }),
                select: { date: true, totalAmount: true },
            }),
            safeLooseGasQuery(
                'revenue.looseGasChart',
                () =>
                    prisma.looseGasSale.findMany({
                        where: {
                            date: { gte: chartRange.startDate, lte: chartRange.endDate },
                            voided: false,
                            ...txRegionScope,
                        },
                        select: { date: true, totalAmount: true },
                    }),
                []
            ),
        ]);

        const chartData = chartBuckets.map((bucket) => ({
            name: bucket.name,
            cylinders: 0,
            looseGas: 0,
            accessories: 0,
        }));

        const b2cChartDiscountSeen = new Set<string>();
        for (const item of chartB2cGas) {
            const idx = findChartBucketIndex(chartBuckets, item.transaction.date);
            if (idx < 0) continue;
            chartData[idx].cylinders += Number(item.totalPrice || 0) - discountOnce(
                b2cChartDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
        }
        for (const item of chartB2cAcc) {
            const idx = findChartBucketIndex(chartBuckets, item.transaction.date);
            if (idx < 0) continue;
            chartData[idx].accessories += Number(item.totalPrice || 0) - discountOnce(
                b2cChartDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
        }
        const chartDiscountSeen = new Set<string>();
        for (const item of chartB2bItems) {
            if (isOpeningDuesSaleItem(item.transaction, item)) continue;
            if (isB2bReturnOrBuybackLine(item)) continue;
            const idx = findChartBucketIndex(chartBuckets, item.transaction.date);
            if (idx < 0) continue;
            const amount = Number(item.totalPrice || 0) - discountOnce(
                chartDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            if (item.cylinderType) chartData[idx].cylinders += amount;
            else chartData[idx].accessories += amount;
        }
        for (const holding of chartRetentions) {
            const idx = findChartBucketIndex(chartBuckets, holding.returnDate);
            if (idx >= 0) chartData[idx].cylinders += Number(holding.returnDeduction || 0);
        }
        for (const discount of chartBalanceDiscounts) {
            const idx = findChartBucketIndex(chartBuckets, discount.date);
            if (idx >= 0) chartData[idx].cylinders -= balanceDiscountRupees(discount.totalAmount);
        }
        for (const sale of chartLooseGasSales) {
            const idx = findChartBucketIndex(chartBuckets, sale.date);
            if (idx >= 0) chartData[idx].looseGas += Number(sale.totalAmount || 0);
        }

        return NextResponse.json({
            items: [...cylinders, ...looseGasItems, ...accessories, ...(allowanceItem ? [allowanceItem] : [])],
            chartData,
            byPaymentMethod,
            period,
            date,
            month,
            year,
            label,
        });
    } catch (error) {
        console.error('Revenue API error:', error);
        return NextResponse.json({ error: 'Failed to fetch revenue data' }, { status: 500 });
    }
}
