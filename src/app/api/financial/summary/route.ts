import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireAdmin } from '@/lib/apiAuth';
import { resolveFinancialPeriod } from '@/lib/financial-period';
import { DEFAULT_WALLETS, buildPaymentMethodTotals, type BankWalletOption } from '@/lib/payment-methods';
import { isOpeningDuesSaleItem } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import { billDiscountAmount, discountOnce } from '@/lib/b2b-bill-discount';
import { vendorNonDiscountPaymentWhere } from '@/lib/vendor-balance-discount';
import {
  b2bBalanceDiscountWhere,
  balanceDiscountProfitDeduction,
  sumBalanceDiscountRupees,
} from '@/lib/b2b-balance-discount';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { getAllWalletsOpeningNets } from '@/lib/bank-ledger-query';
import { safeLooseGasQuery } from '@/lib/loose-gas-pricing';

export async function GET(request: NextRequest) {
    try {
        const auth = await requireAdmin();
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

        // 1. Revenue + B2B items (single fetch used for revenue AND gross profit)
        const [b2cGasRev, b2cAccRev, b2cDeliveryRev, b2bItems, b2cSecurityRetentionSum, b2cProfit, b2bBalanceDiscounts, looseGasSummaryAgg] =
            await Promise.all([
                prisma.b2CTransactionGasItem.aggregate({
                    where: {
                        transaction: {
                            date: { gte: startDate, lte: endDate },
                            voided: false,
                            ...txRegionScope,
                        },
                    },
                    _sum: { totalPrice: true },
                }),
                prisma.b2CTransactionAccessoryItem.aggregate({
                    where: {
                        transaction: {
                            date: { gte: startDate, lte: endDate },
                            voided: false,
                            ...txRegionScope,
                        },
                    },
                    _sum: { totalPrice: true },
                }),
                prisma.b2CTransaction.aggregate({
                    where: {
                        date: { gte: startDate, lte: endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                    _sum: { deliveryCharges: true, discountAmount: true },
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
                        totalPrice: true,
                        pricePerItem: true,
                        cylinderType: true,
                        quantity: true,
                        costPrice: true,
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
                                customer: { select: { marginCategory: true } },
                            },
                        },
                    },
                }),
                prisma.b2CCylinderHolding.aggregate({
                    where: {
                        isReturned: true,
                        returnDate: { gte: startDate, lte: endDate },
                        returnDeduction: { gt: 0 },
                        customer: regionScope,
                    },
                    _sum: { returnDeduction: true },
                }),
                prisma.b2CTransaction.aggregate({
                    where: {
                        date: { gte: startDate, lte: endDate },
                        voided: false,
                        ...txRegionScope,
                    },
                    _sum: { actualProfit: true },
                }),
                prisma.b2BTransaction.findMany({
                    where: b2bBalanceDiscountWhere({
                        date: { gte: startDate, lte: endDate },
                        ...txRegionScope,
                    }),
                    select: { totalAmount: true },
                }),
                safeLooseGasQuery(
                    'summary.looseGasAgg',
                    () =>
                        prisma.looseGasSale.aggregate({
                            where: {
                                date: { gte: startDate, lte: endDate },
                                voided: false,
                                ...txRegionScope,
                            },
                            _sum: { totalAmount: true, actualProfit: true },
                        }),
                    { _sum: { totalAmount: null, actualProfit: null } }
                ),
            ]);

        const b2cSalesRevenue =
            Number(b2cGasRev._sum.totalPrice || 0) +
            Number(b2cAccRev._sum.totalPrice || 0) +
            Number(b2cDeliveryRev._sum.deliveryCharges || 0) -
            Number(b2cDeliveryRev._sum.discountAmount || 0);

        const revenueDiscountSeen = new Set<string>();
        const b2bSalesRevenue = b2bItems.reduce((sum, item) => {
            if (isOpeningDuesSaleItem(item.transaction, item)) return sum;
            if (isB2bReturnOrBuybackLine(item)) return sum;
            const discount = discountOnce(
                revenueDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            return sum + Number(item.totalPrice || 0) - discount;
        }, 0);

        const b2bAllowance = sumBalanceDiscountRupees(b2bBalanceDiscounts);
        const b2cSecurityRetention = Number(b2cSecurityRetentionSum._sum.returnDeduction || 0);
        const looseGasRevenue = Number(looseGasSummaryAgg._sum.totalAmount || 0);
        const looseGasGrossProfit = Number(looseGasSummaryAgg._sum.actualProfit || 0);
        const totalRevenue =
            b2cSalesRevenue + b2bSalesRevenue - b2bAllowance + b2cSecurityRetention + looseGasRevenue;

        // 2. Expenses (office + personal)
        const [officeExpensesSum, personalExpensesSum] = await Promise.all([
            prisma.officeExpense.aggregate({
                where: {
                    expenseDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                _sum: { amount: true },
            }),
            prisma.personalExpense.aggregate({
                where: {
                    expenseDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                _sum: { amount: true },
            }),
        ]);

        const totalExpenses =
            Number(officeExpensesSum._sum.amount || 0) +
            Number(personalExpensesSum._sum.amount || 0);

        // 3. Profit (Gross Profit) — reuse b2bItems from step 1
        let b2bGrossProfit = 0;
        const profitDiscountSeen = new Set<string>();
        b2bItems.forEach((item) => {
            if (isOpeningDuesSaleItem(item.transaction, item)) return;
            if (isB2bReturnOrBuybackLine(item)) return;
            b2bGrossProfit -= discountOnce(
                profitDiscountSeen,
                item.transaction.id,
                item.transaction.discountAmount
            );
            if (item.cylinderType) {
                const marginPerKg = Number(
                    item.transaction.customer?.marginCategory?.marginPerKg || 0
                );
                let capacity = getCapacityFromTypeString(item.cylinderType) || 15;
                const match = item.cylinderType.match(/(\d+)(?:_(\d+))?/);
                if (!(capacity > 0) && match) {
                    capacity = match[2]
                        ? parseFloat(`${match[1]}.${match[2]}`)
                        : parseFloat(match[1]);
                }
                b2bGrossProfit += calculateGasLineProfit({
                    pricePerItem: Number(item.pricePerItem),
                    quantity: Number(item.quantity),
                    costPrice: Number(item.costPrice || 0),
                    capacityKg: capacity,
                    marginPerKg,
                });
            } else {
                const costPrice = Number(item.costPrice || 0);
                if (costPrice > 0) {
                    b2bGrossProfit +=
                        Number(item.totalPrice) - costPrice * Number(item.quantity);
                } else {
                    b2bGrossProfit += Number(item.totalPrice) * 0.2;
                }
            }
        });

        const totalProfit =
            Number(b2cProfit._sum.actualProfit || 0) +
            b2bGrossProfit +
            looseGasGrossProfit -
            balanceDiscountProfitDeduction(b2bAllowance);

        // 4. Salaries
        const salaryWhere =
            period === 'all'
                ? { ...regionScope }
                : period === 'day'
                ? { paidDate: { gte: startDate, lte: endDate }, ...regionScope }
                : period === 'year'
                    ? { year, ...regionScope }
                    : { month: month!, year, ...regionScope };

        const salariesSum = await prisma.salaryRecord.aggregate({
            where: salaryWhere,
            _sum: { amount: true },
        });

        const totalSalaries = Number(salariesSum._sum.amount || 0);

        // 5. Net balance by payment method — include opening balances up to startDate so wallet cards reflect actual closing balance
        const [
            activeWalletsDoc,
            b2bPaidSales,
            b2bPaymentTxs,
            b2cPayments,
            looseGasByMethod,
            vendorPayments,
            officeExpensesByMethod,
            personalExpensesByMethod,
            salaryPaymentsByMethod,
            bankMovements,
        ] = await Promise.all([
            prisma.bankWallet.findMany({
                where: { isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma.b2BTransaction.groupBy({
                by: ['paymentMethod'],
                where: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    transactionType: 'SALE',
                    paidAmount: { gt: 0 },
                    paymentMethod: { not: null },
                    ...txRegionScope,
                },
                _sum: { paidAmount: true },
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
            safeLooseGasQuery(
                'summary.looseGasByMethod',
                () =>
                    prisma.looseGasSale.groupBy({
                        by: ['paymentMethod'],
                        where: {
                            date: { gte: startDate, lte: endDate },
                            voided: false,
                            ...txRegionScope,
                        },
                        _sum: { totalAmount: true },
                    }),
                []
            ),
            prisma.vendorPayment.groupBy({
                by: ['method'],
                where: {
                    paymentDate: { gte: startDate, lte: endDate },
                    status: 'COMPLETED',
                    ...vendorNonDiscountPaymentWhere(),
                    ...txRegionScope,
                },
                _sum: { amount: true },
            }),
            prisma.officeExpense.groupBy({
                by: ['paymentMethod'],
                where: {
                    expenseDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                _sum: { amount: true },
            }),
            prisma.personalExpense.groupBy({
                by: ['paymentMethod'],
                where: {
                    expenseDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                _sum: { amount: true },
            }),
            prisma.salaryRecord.groupBy({
                by: ['paymentMethod'],
                where: {
                    paidDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                _sum: { amount: true },
            }),
            prisma.bankMovement.findMany({
                where: {
                    movementDate: { gte: startDate, lte: endDate },
                    ...regionScope,
                },
                select: {
                    type: true,
                    fromMethod: true,
                    toMethod: true,
                    amount: true,
                },
            }),
        ]);

        const movementCollections: { method: string | null; amount: number }[] = [];
        const movementDeductions: { method: string | null; amount: number }[] = [];
        for (const movement of bankMovements) {
            const amount = Number(movement.amount || 0);
            if (!amount) continue;
            if (movement.type === 'DEPOSIT') {
                movementCollections.push({ method: movement.toMethod, amount });
            } else if (movement.type === 'TRANSFER') {
                movementDeductions.push({ method: movement.fromMethod, amount });
                movementCollections.push({ method: movement.toMethod, amount });
            } else if (movement.type === 'WITHDRAWAL') {
                movementDeductions.push({ method: movement.fromMethod, amount });
            }
        }

        const activeWallets: BankWalletOption[] =
            activeWalletsDoc.length > 0 ? (activeWalletsDoc as any) : (DEFAULT_WALLETS as any);

        const openingBalances =
            period === 'all'
                ? undefined
                : await getAllWalletsOpeningNets({
                      regionId,
                      beforeDate: startDate,
                      wallets: activeWallets,
                  });

        const b2cCollections: { method: string | null; amount: number }[] = [];
        const b2cDeductions: { method: string | null; amount: number }[] = [];

        for (const tx of b2cPayments) {
            const returnAmount = tx.securityItems
                ?.filter((s) => s.isReturn)
                .reduce((sum, s) => sum + Number(s.totalPrice || 0), 0) || 0;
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
                if (returnAmount > 0) {
                    b2cDeductions.push({ method: tx.paymentMethod, amount: returnAmount });
                }
            } else {
                const fallbackAmount = Number(tx.finalAmount || tx.totalAmount || 0);
                if (fallbackAmount > 0) {
                    b2cCollections.push({ method: tx.paymentMethod, amount: fallbackAmount });
                }
            }
        }

        const byPaymentMethod = buildPaymentMethodTotals({
            openingBalances,
            collections: [
                ...b2bPaidSales.map((row) => ({
                    method: row.paymentMethod,
                    amount: Number(row._sum.paidAmount || 0),
                })),
                ...b2bPaymentTxs.map((tx) => ({
                    method: tx.paymentMethod,
                    amount: Number(tx.paidAmount != null ? tx.paidAmount : tx.totalAmount) || 0,
                })),
                ...b2cCollections,
                ...looseGasByMethod.map((row) => ({
                    method: row.paymentMethod,
                    amount: Number(row._sum.totalAmount || 0),
                })),
                ...movementCollections,
            ],
            deductions: [
                ...vendorPayments.map((row) => ({
                    method: row.method,
                    amount: Number(row._sum.amount || 0),
                })),
                ...officeExpensesByMethod.map((row) => ({
                    method: row.paymentMethod,
                    amount: Number(row._sum.amount || 0),
                })),
                ...personalExpensesByMethod.map((row) => ({
                    method: row.paymentMethod,
                    amount: Number(row._sum.amount || 0),
                })),
                ...salaryPaymentsByMethod.map((row) => ({
                    method: row.paymentMethod,
                    amount: Number(row._sum.amount || 0),
                })),
                ...b2cDeductions,
                ...movementDeductions,
            ],
            wallets: activeWallets,
        });

        const isSuperAdmin = auth.session.user.role === 'SUPER_ADMIN';

        return NextResponse.json({
            totalRevenue: isSuperAdmin ? totalRevenue : 0,
            totalExpenses,
            totalProfit: isSuperAdmin ? totalProfit : 0,
            totalSalaries: isSuperAdmin ? totalSalaries : 0,
            byPaymentMethod,
            wallets: activeWallets,
            period,
            date,
            month,
            year,
            label,
        });
    } catch (error) {
        console.error('Financial Summary API Error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
