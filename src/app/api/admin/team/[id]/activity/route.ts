import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getActiveRegionId } from '@/lib/region';
import { resolveFinancialPeriod } from '@/lib/financial-period';
import {
    formatB2bTransactionActivity,
    formatB2cTransactionActivity,
} from '@/lib/transaction-activity-summary';

const B2B_TX_ACTIONS = new Set(['B2B_TRANSACTION_CREATED', 'B2B_TRANSACTION_VOIDED']);
const B2C_TX_ACTIONS = new Set(['B2C_TRANSACTION_CREATED', 'B2C_TRANSACTION_VOIDED']);

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> } // Correct type for dynamic routes in Next.js 15
) {
    try {
        const session = await getServerSession(authOptions);

        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const activeRegionId = getActiveRegionId(request);
        const { searchParams } = new URL(request.url);
        const loadAll = searchParams.get('all') === 'true';
        const periodParam = searchParams.get('period');

        const dateRangeWhere =
            periodParam === 'day' || periodParam === 'month' || periodParam === 'year'
                ? (() => {
                    const resolved = resolveFinancialPeriod({
                        period: periodParam,
                        date: searchParams.get('date'),
                        month: searchParams.get('month'),
                        year: searchParams.get('year'),
                    });
                    return { createdAt: { gte: resolved.startDate, lte: resolved.endDate } };
                })()
                : {};

        const activityLogs = await prisma.activityLog.findMany({
            where: {
                userId: id,
                ...(activeRegionId ? { regionId: activeRegionId } : {}),
                ...dateRangeWhere,
            },
            orderBy: { createdAt: 'desc' },
            ...(loadAll ? {} : { take: 50 }),
            select: {
                id: true,
                action: true,
                entityId: true,
                details: true,
                link: true,
                createdAt: true,
                region: {
                    select: { id: true, name: true, code: true },
                },
            },
        });

        const b2bIds = Array.from(
            new Set(
                activityLogs
                    .filter((log) => B2B_TX_ACTIONS.has(log.action) && log.entityId)
                    .map((log) => log.entityId as string),
            ),
        );
        const b2cIds = Array.from(
            new Set(
                activityLogs
                    .filter((log) => B2C_TX_ACTIONS.has(log.action) && log.entityId)
                    .map((log) => log.entityId as string),
            ),
        );

        const [b2bTxs, b2cTxs] = await Promise.all([
            b2bIds.length > 0
                ? prisma.b2BTransaction.findMany({
                    where: { id: { in: b2bIds } },
                    select: {
                        id: true,
                        transactionType: true,
                        billSno: true,
                        totalAmount: true,
                        paidAmount: true,
                        unpaidAmount: true,
                        discountAmount: true,
                        paymentMethod: true,
                        notes: true,
                        paymentReference: true,
                        voidReason: true,
                        customer: { select: { name: true } },
                        items: {
                            select: {
                                productName: true,
                                category: true,
                                quantity: true,
                                cylinderType: true,
                                cylinderVariantKey: true,
                                returnedCondition: true,
                                remainingKg: true,
                                buybackRate: true,
                                buybackTotal: true,
                            },
                        },
                    },
                })
                : Promise.resolve([]),
            b2cIds.length > 0
                ? prisma.b2CTransaction.findMany({
                    where: { id: { in: b2cIds } },
                    select: {
                        id: true,
                        billSno: true,
                        totalAmount: true,
                        finalAmount: true,
                        discountAmount: true,
                        deliveryCharges: true,
                        paymentMethod: true,
                        voidReason: true,
                        customer: { select: { name: true } },
                        gasItems: {
                            select: {
                                cylinderType: true,
                                cylinderVariantKey: true,
                                quantity: true,
                            },
                        },
                        securityItems: {
                            select: {
                                cylinderType: true,
                                cylinderVariantKey: true,
                                quantity: true,
                                isReturn: true,
                            },
                        },
                        accessoryItems: {
                            select: {
                                productName: true,
                                quantity: true,
                            },
                        },
                    },
                })
                : Promise.resolve([]),
        ]);

        const b2bById = new Map(b2bTxs.map((tx) => [tx.id, tx]));
        const b2cById = new Map(b2cTxs.map((tx) => [tx.id, tx]));

        const formattedLogs = activityLogs.map(({ entityId, ...log }) => {
            if (entityId && B2B_TX_ACTIONS.has(log.action)) {
                const tx = b2bById.get(entityId);
                if (tx) {
                    const isVoided = log.action === 'B2B_TRANSACTION_VOIDED';
                    return {
                        ...log,
                        details: formatB2bTransactionActivity({
                            transactionType: tx.transactionType,
                            customerName: tx.customer?.name || 'Customer',
                            billSno: tx.billSno,
                            totalAmount: tx.totalAmount,
                            paidAmount: tx.paidAmount,
                            unpaidAmount: tx.unpaidAmount,
                            discountAmount: tx.discountAmount,
                            paymentMethod: tx.paymentMethod,
                            notes: tx.notes,
                            paymentReference: tx.paymentReference,
                            items: tx.items,
                            voided: isVoided,
                            voidReason: isVoided ? tx.voidReason : null,
                        }).details,
                    };
                }
            }
            if (entityId && B2C_TX_ACTIONS.has(log.action)) {
                const tx = b2cById.get(entityId);
                if (tx) {
                    const isVoided = log.action === 'B2C_TRANSACTION_VOIDED';
                    return {
                        ...log,
                        details: formatB2cTransactionActivity({
                            customerName: tx.customer?.name || 'B2C Customer',
                            billSno: tx.billSno,
                            finalAmount: tx.finalAmount,
                            totalAmount: tx.totalAmount,
                            discountAmount: tx.discountAmount,
                            deliveryCharges: tx.deliveryCharges,
                            paymentMethod: tx.paymentMethod,
                            gasItems: tx.gasItems,
                            securityItems: tx.securityItems,
                            accessoryItems: tx.accessoryItems,
                            voided: isVoided,
                            voidReason: isVoided ? tx.voidReason : null,
                        }).details,
                    };
                }
            }
            return log;
        });

        return NextResponse.json(formattedLogs);

    } catch (error) {
        console.error('Error fetching activity logs:', error);
        return NextResponse.json(
            { error: 'Failed to fetch activity logs' },
            { status: 500 }
        );
    }
}
