import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireSuperAdmin } from '@/lib/apiAuth';
import {
    getFinancialChartBuckets,
    getFinancialChartRange,
    findChartBucketIndex,
    resolveFinancialPeriod,
} from '@/lib/financial-period';
import { isOpeningDuesSaleItem } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import { discountOnce } from '@/lib/b2b-bill-discount';
import {
    b2bBalanceDiscountLineItem,
    b2bBalanceDiscountWhere,
    balanceDiscountProfitDeduction,
    sumBalanceDiscountRupees,
} from '@/lib/b2b-balance-discount';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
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
        const periodStartMs = startDate.getTime();
        const periodEndMs = endDate.getTime();

        const cylinderTypes = await prisma.cylinder.findMany({
            where: regionScope,
            distinct: ['cylinderType'],
            select: { cylinderType: true, typeName: true, capacity: true },
        });
        const typeLabels = new Map(
            cylinderTypes.map((ct) => [
                ct.cylinderType,
                ct.typeName ? `${ct.typeName} (${ct.capacity}kg)` : ct.cylinderType,
            ])
        );

        // One chart-range hydrate — period product maps filter in memory (avoids double fetch).
        const chartBuckets = getFinancialChartBuckets(resolved);
        const chartRange = getFinancialChartRange(chartBuckets);
        const fetchStartDate = period === 'all' ? startDate : chartRange.startDate;
        const fetchEndDate = period === 'all' ? new Date() : chartRange.endDate;

        const [chartB2cGas, chartB2cAcc, chartB2bItems, chartRetentions, chartBalanceDiscounts, chartLooseGasSales] = await Promise.all([
            prisma.b2CTransactionGasItem.findMany({
                where: {
                    transaction: {
                        date: { gte: fetchStartDate, lte: fetchEndDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    cylinderType: true,
                    quantity: true,
                    totalPrice: true,
                    totalCost: true,
                    profitMargin: true,
                    transaction: { select: { id: true, date: true, discountAmount: true } },
                },
            }),
            prisma.b2CTransactionAccessoryItem.findMany({
                where: {
                    transaction: {
                        date: { gte: fetchStartDate, lte: fetchEndDate },
                        voided: false,
                        ...txRegionScope,
                    },
                },
                select: {
                    productName: true,
                    quantity: true,
                    totalPrice: true,
                    totalCost: true,
                    profitMargin: true,
                    transaction: { select: { id: true, date: true, discountAmount: true } },
                },
            }),
            prisma.b2BTransactionItem.findMany({
                where: {
                    transaction: {
                        date: { gte: fetchStartDate, lte: fetchEndDate },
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
                    costPrice: true,
                    returnedCondition: true,
                    remainingKg: true,
                    buybackRate: true,
                    transaction: {
                        select: {
                            id: true,
                            date: true,
                            customerId: true,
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
                    returnDate: { gte: fetchStartDate, lte: fetchEndDate },
                    returnDeduction: { gt: 0 },
                    customer: regionScope,
                },
                select: {
                    cylinderType: true,
                    cylinderVariantKey: true,
                    quantity: true,
                    returnDeduction: true,
                    returnDate: true,
                },
            }),
            prisma.b2BTransaction.findMany({
                where: b2bBalanceDiscountWhere({
                    date: { gte: fetchStartDate, lte: fetchEndDate },
                    ...txRegionScope,
                }),
                select: { date: true, totalAmount: true },
            }),
            safeLooseGasQuery(
                'profit.looseGasChart',
                () =>
                    prisma.looseGasSale.findMany({
                        where: {
                            date: { gte: fetchStartDate, lte: fetchEndDate },
                            voided: false,
                            ...txRegionScope,
                        },
                        select: {
                            date: true,
                            quantityKg: true,
                            totalAmount: true,
                            totalCost: true,
                            actualProfit: true,
                        },
                    }),
                []
            ),
        ]);

        const inPeriod = (d: Date | string) => {
            const ms = new Date(d).getTime();
            return ms >= periodStartMs && ms <= periodEndMs;
        };

        const b2cGasItems = chartB2cGas.filter((i) => inPeriod(i.transaction.date));
        const b2cAccessoryItems = chartB2cAcc.filter((i) => inPeriod(i.transaction.date));
        const b2bItems = chartB2bItems.filter((i) => inPeriod(i.transaction.date));
        const periodRetentions = chartRetentions.filter(
            (h) => h.returnDate && inPeriod(h.returnDate)
        );
        const periodBalanceDiscounts = chartBalanceDiscounts.filter((t) => inPeriod(t.date));
        const periodLooseGas = chartLooseGasSales.filter((s) => inPeriod(s.date));
        const allowanceItem = b2bBalanceDiscountLineItem(
            sumBalanceDiscountRupees(periodBalanceDiscounts),
        );

        // Same margin maps as before (built from period customers only).
        const b2bCustomerIds = [...new Set(b2bItems.map((i) => i.transaction.customerId))];
        const customersWithMargin = await prisma.customer.findMany({
            where: { id: { in: b2bCustomerIds }, ...regionScope },
            select: { id: true, marginCategoryId: true },
        });
        const marginCategoryIds = [
            ...new Set(customersWithMargin.map((c) => c.marginCategoryId).filter(Boolean)),
        ] as string[];
        const marginCategories = await prisma.marginCategory.findMany({
            where: { id: { in: marginCategoryIds } },
        });
        const marginMap = new Map(
            marginCategories.map((mc) => [mc.id, Number(mc.marginPerKg)])
        );
        const custMarginMap = new Map(
            customersWithMargin.map((c) => [c.id, c.marginCategoryId])
        );

        const cylinderMap = new Map<
            string,
            { qty: number; revenue: number; cost: number; profit: number }
        >();
        const accessoryMap = new Map<
            string,
            { qty: number; revenue: number; cost: number; profit: number }
        >();

        const b2cDiscountSeen = new Set<string>();
        b2cGasItems.forEach((item) => {
            const key = item.cylinderType;
            const billDiscount = discountOnce(
                b2cDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            const existing = cylinderMap.get(key) || { qty: 0, revenue: 0, cost: 0, profit: 0 };
            existing.qty += item.quantity;
            existing.revenue += Number(item.totalPrice) - billDiscount;
            existing.cost += Number(item.totalCost || 0);
            existing.profit += Number(item.profitMargin || 0) - billDiscount;
            cylinderMap.set(key, existing);
        });

        b2cAccessoryItems.forEach((item) => {
            const key = item.productName;
            const billDiscount = discountOnce(
                b2cDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            const existing = accessoryMap.get(key) || { qty: 0, revenue: 0, cost: 0, profit: 0 };
            existing.qty += item.quantity;
            existing.revenue += Number(item.totalPrice) - billDiscount;
            existing.cost += Number(item.totalCost || 0);
            existing.profit += Number(item.profitMargin || 0) - billDiscount;
            accessoryMap.set(key, existing);
        });

        const profitDiscountSeen = new Set<string>();
        b2bItems.forEach((item) => {
            if (isOpeningDuesSaleItem(item.transaction, item)) return;
            if (isB2bReturnOrBuybackLine(item)) return;
            const billDiscount = discountOnce(
                profitDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            const qty = Number(item.quantity);
            const revenue = Number(item.totalPrice) - billDiscount;
            const costPrice = Number(item.costPrice || 0);
            if (item.cylinderType) {
                const key = item.cylinderType;
                const existing = cylinderMap.get(key) || { qty: 0, revenue: 0, cost: 0, profit: 0 };
                existing.qty += qty;
                existing.revenue += revenue;
                const marginCategoryId = custMarginMap.get(item.transaction.customerId);
                const marginPerKg = marginCategoryId ? marginMap.get(marginCategoryId) || 0 : 0;
                let capacity = getCapacityFromTypeString(item.cylinderType) || 15;
                const match = item.cylinderType.match(/(\d+)(?:_(\d+))?/);
                if (!(capacity > 0) && match) {
                    capacity = match[2]
                        ? parseFloat(`${match[1]}.${match[2]}`)
                        : parseFloat(match[1]);
                }
                const profit = calculateGasLineProfit({
                    pricePerItem: Number(item.pricePerItem),
                    quantity: qty,
                    costPrice,
                    capacityKg: capacity,
                    marginPerKg,
                }) - billDiscount;
                existing.cost += costPrice > 0 ? costPrice * qty : Math.max(0, revenue - profit);
                existing.profit += profit;
                cylinderMap.set(key, existing);
            } else {
                const key = item.productName || item.category || 'Unknown Accessory';
                const existing = accessoryMap.get(key) || { qty: 0, revenue: 0, cost: 0, profit: 0 };
                existing.qty += qty;
                existing.revenue += revenue;
                if (costPrice > 0) {
                    const profit = (Number(item.pricePerItem) - costPrice) * qty - billDiscount;
                    existing.cost += costPrice * qty;
                    existing.profit += profit;
                } else {
                    const lineRevenue = Number(item.totalPrice);
                    existing.cost += lineRevenue * 0.8;
                    existing.profit += lineRevenue * 0.2 - billDiscount;
                }
                accessoryMap.set(key, existing);
            }
        });

        const cylinders = Array.from(cylinderMap.entries()).map(([type, data]) => ({
            name: typeLabels.get(type) || type,
            type: 'Cylinder',
            quantity: data.qty,
            revenue: data.revenue,
            cost: data.cost,
            profit: data.profit,
        }));

        // Retention product rows — same groupBy semantics as before (period only)
        const retentionByType = new Map<
            string,
            { qty: number; retention: number; cylinderType: string }
        >();
        for (const h of periodRetentions) {
            const key = `${h.cylinderType}|||${h.cylinderVariantKey || ''}`;
            const existing = retentionByType.get(key) || {
                qty: 0,
                retention: 0,
                cylinderType: h.cylinderType,
            };
            existing.qty += Number(h.quantity || 0);
            existing.retention += Number(h.returnDeduction || 0);
            retentionByType.set(key, existing);
        }
        for (const g of retentionByType.values()) {
            if (g.retention <= 0) continue;
            const typeLabel = typeLabels.get(g.cylinderType) || g.cylinderType;
            cylinders.push({
                name: `${typeLabel} — security return (retained)`,
                type: 'Cylinder',
                quantity: g.qty,
                revenue: g.retention,
                cost: 0,
                profit: g.retention,
            });
        }

        const accessories = Array.from(accessoryMap.entries()).map(([name, data]) => ({
            name,
            type: 'Accessory',
            quantity: data.qty,
            revenue: data.revenue,
            cost: data.cost,
            profit: data.profit,
        }));

        const looseGasKg = periodLooseGas.reduce((s, r) => s + Number(r.quantityKg || 0), 0);
        const looseGasRevenue = periodLooseGas.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
        const looseGasCost = periodLooseGas.reduce((s, r) => s + Number(r.totalCost || 0), 0);
        const looseGasProfit = periodLooseGas.reduce((s, r) => s + Number(r.actualProfit || 0), 0);
        const looseGasItems =
            looseGasKg > 0 || looseGasRevenue > 0
                ? [
                      {
                          name: 'Loose Gas (Warehouse kg Sales)',
                          type: 'LooseGas',
                          quantity: Math.round(looseGasKg * 100) / 100,
                          revenue: looseGasRevenue,
                          cost: looseGasCost,
                          profit: looseGasProfit,
                      },
                  ]
                : [];

        const chartData = chartBuckets.map((bucket) => ({
            name: bucket.name,
            profit: 0,
        }));

        const b2cChartDiscountSeen = new Set<string>();
        for (const item of chartB2cGas) {
            const idx = findChartBucketIndex(chartBuckets, item.transaction.date);
            if (idx < 0) continue;
            chartData[idx].profit += Number(item.profitMargin || 0) - discountOnce(
                b2cChartDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
        }
        for (const item of chartB2cAcc) {
            const idx = findChartBucketIndex(chartBuckets, item.transaction.date);
            if (idx < 0) continue;
            chartData[idx].profit += Number(item.profitMargin || 0) - discountOnce(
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
            const billDiscount = discountOnce(
                chartDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            const qty = Number(item.quantity);
            const revenue = Number(item.totalPrice);
            const costPrice = Number(item.costPrice || 0);
            if (item.cylinderType) {
                const marginCategoryId = custMarginMap.get(item.transaction.customerId);
                const marginPerKg = marginCategoryId ? marginMap.get(marginCategoryId) || 0 : 0;
                let capacity = getCapacityFromTypeString(item.cylinderType) || 15;
                const match = item.cylinderType.match(/(\d+)(?:_(\d+))?/);
                if (!(capacity > 0) && match) {
                    capacity = match[2]
                        ? parseFloat(`${match[1]}.${match[2]}`)
                        : parseFloat(match[1]);
                }
                chartData[idx].profit += calculateGasLineProfit({
                    pricePerItem: Number(item.pricePerItem),
                    quantity: qty,
                    costPrice,
                    capacityKg: capacity,
                    marginPerKg,
                }) - billDiscount;
            } else if (costPrice > 0) {
                chartData[idx].profit += (Number(item.pricePerItem) - costPrice) * qty - billDiscount;
            } else {
                chartData[idx].profit += revenue * 0.2 - billDiscount;
            }
        }
        for (const holding of chartRetentions) {
            const idx = findChartBucketIndex(chartBuckets, holding.returnDate);
            if (idx >= 0) chartData[idx].profit += Number(holding.returnDeduction || 0);
        }
        for (const discount of chartBalanceDiscounts) {
            const idx = findChartBucketIndex(chartBuckets, discount.date);
            if (idx >= 0) chartData[idx].profit -= balanceDiscountProfitDeduction(discount.totalAmount);
        }
        for (const sale of chartLooseGasSales) {
            const idx = findChartBucketIndex(chartBuckets, sale.date);
            if (idx >= 0) chartData[idx].profit += Number(sale.actualProfit || 0);
        }

        return NextResponse.json({
            items: [...cylinders, ...looseGasItems, ...accessories, ...(allowanceItem ? [allowanceItem] : [])],
            chartData,
            period,
            date,
            month,
            year,
            label,
        });
    } catch (error) {
        console.error('Profit API error:', error);
        return NextResponse.json({ error: 'Failed to fetch profit data' }, { status: 500 });
    }
}
