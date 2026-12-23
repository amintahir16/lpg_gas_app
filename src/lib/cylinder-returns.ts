import { prisma } from '@/lib/db';
import { regionScopedWhere } from '@/lib/region';
import { buildCylinderTypeLabelMap, resolveCylinderVariantGroup } from '@/lib/cylinder-variant-key';

export type CylinderReturnKind = 'Empty' | 'Buyback';

export interface CylinderReturnItem {
    name: string;
    kind: CylinderReturnKind;
    rawType: string;
    quantity: number;
}

/**
 * Cylinders received back from customers in the period:
 * - B2B empty returns (RETURN_EMPTY transactions and empties returned inside a SALE)
 * - B2B buybacks (cylinders returned with remaining gas for credit)
 * - B2C security returns (customer hands the cylinder back for a security refund)
 * - B2C gas refill swaps (customer hands back an empty cylinder in exchange for a full refill; refillSwapQuantity > 0)
 * Voided transactions are excluded. Classification matches `splitB2bCylinderItems`.
 */
export async function getCylinderReturnsData({
    startDate,
    endDate,
    regionId,
}: {
    startDate: Date;
    endDate: Date;
    regionId?: string | null;
}): Promise<CylinderReturnItem[]> {
    const txRegionScope = regionId ? { regionId } : {};

    const [b2bItems, b2cReturns, b2cRefillSwaps, cylinderTypes] = await Promise.all([
        prisma.b2BTransactionItem.findMany({
            where: {
                cylinderType: { not: null },
                transaction: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    ...txRegionScope,
                },
                OR: [
                    { transaction: { transactionType: { in: ['RETURN_EMPTY', 'BUYBACK'] } } },
                    { returnedCondition: { not: null } },
                    { remainingKg: { gt: 0 } },
                    { buybackRate: { not: null } },
                ],
            },
            select: {
                transactionId: true,
                cylinderType: true,
                cylinderVariantKey: true,
                quantity: true,
                remainingKg: true,
                buybackRate: true,
                transaction: { select: { transactionType: true } },
            },
        }),
        prisma.b2CTransactionSecurityItem.findMany({
            where: {
                isReturn: true,
                transaction: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    ...txRegionScope,
                },
            },
            select: { cylinderType: true, cylinderVariantKey: true, quantity: true },
        }),
        prisma.b2CTransactionGasItem.findMany({
            where: {
                refillSwapQuantity: { gt: 0 },
                transaction: {
                    date: { gte: startDate, lte: endDate },
                    voided: false,
                    ...txRegionScope,
                },
            },
            select: {
                cylinderType: true,
                cylinderVariantKey: true,
                refillSwapQuantity: true,
            },
        }),
        prisma.cylinder.findMany({
            where: regionScopedWhere(regionId),
            distinct: ['cylinderType'],
            select: { cylinderType: true, typeName: true, capacity: true },
        }),
    ]);

    const typeLabels = buildCylinderTypeLabelMap(cylinderTypes);

    const totals = new Map<string, { name: string; rawType: string; kind: CylinderReturnKind; qty: number }>();
    const add = (
        cylinderType: string,
        cylinderVariantKey: string | null | undefined,
        kind: CylinderReturnKind,
        qty: number,
    ) => {
        if (!(qty > 0)) return;
        const { key: variantKey, name, rawType } = resolveCylinderVariantGroup(
            cylinderType,
            cylinderVariantKey,
            typeLabels,
        );
        const key = `${kind}|${variantKey}`;
        const existing = totals.get(key) || { name, rawType, kind, qty: 0 };
        existing.qty += qty;
        totals.set(key, existing);
    };

    const txHasExplicitBuybackLine = new Set<string>();
    b2bItems.forEach((item) => {
        if (Number(item.remainingKg || 0) > 0 || item.buybackRate !== null) {
            txHasExplicitBuybackLine.add(item.transactionId);
        }
    });

    b2bItems.forEach((item) => {
        if (!item.cylinderType) return;
        const hasExplicitBuyback =
            Number(item.remainingKg || 0) > 0 || item.buybackRate !== null;
        // Mixed Empty Return + Buyback transactions carry transactionType BUYBACK;
        // only fall back to transactionType when no line in that tx has explicit buyback fields (legacy rows).
        const isBuyback =
            hasExplicitBuyback ||
            (item.transaction.transactionType === 'BUYBACK' &&
                !txHasExplicitBuybackLine.has(item.transactionId));
        add(item.cylinderType, item.cylinderVariantKey, isBuyback ? 'Buyback' : 'Empty', Number(item.quantity));
    });

    b2cReturns.forEach((item) => {
        add(item.cylinderType, item.cylinderVariantKey, 'Empty', item.quantity);
    });

    b2cRefillSwaps.forEach((item) => {
        add(item.cylinderType, item.cylinderVariantKey, 'Empty', item.refillSwapQuantity);
    });

    return Array.from(totals.values())
        .map((t) => ({
            name: t.name,
            kind: t.kind,
            rawType: t.rawType,
            quantity: t.qty,
        }))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'Empty' ? -1 : 1));
}
