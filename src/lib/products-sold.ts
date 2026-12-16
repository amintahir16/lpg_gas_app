import { prisma } from '@/lib/db';
import { regionScopedWhere } from '@/lib/region';
import { isOpeningDuesSaleItem } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { discountOnce } from '@/lib/b2b-bill-discount';
import { buildCylinderTypeLabelMap, resolveCylinderVariantGroup } from '@/lib/cylinder-variant-key';

export interface ProductsSoldItem {
    name: string;
    type: 'Cylinder' | 'Accessory';
    rawType: string;
    quantity: number;
    revenue: number;
}

export async function getProductsSoldData({
    startDate,
    endDate,
    regionId,
}: {
    startDate: Date;
    endDate: Date;
    regionId?: string | null;
}): Promise<ProductsSoldItem[]> {
    const regionScope = regionScopedWhere(regionId);
    const txRegionScope = regionId ? { regionId } : {};

    const [b2cGasItems, b2cAccessoryItems, b2bItems] = await Promise.all([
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
                cylinderVariantKey: true,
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
                cylinderVariantKey: true,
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
    ]);

    const cylinderTypes = await prisma.cylinder.findMany({
        where: regionScopedWhere(regionId),
        distinct: ['cylinderType'],
        select: { cylinderType: true, typeName: true, capacity: true },
    });
    const typeLabels = buildCylinderTypeLabelMap(cylinderTypes);

    const cylinderMap = new Map<string, { name: string; rawType: string; qty: number; revenue: number }>();
    const accessoryMap = new Map<string, { qty: number; revenue: number }>();

    const b2cDiscountSeen = new Set<string>();
    b2cGasItems.forEach((item) => {
        const { key, name, rawType } = resolveCylinderVariantGroup(
            item.cylinderType,
            item.cylinderVariantKey,
            typeLabels
        );
        const existing = cylinderMap.get(key) || { name, rawType, qty: 0, revenue: 0 };
        existing.qty += item.quantity;
        existing.revenue += Number(item.totalPrice) - discountOnce(
            b2cDiscountSeen,
            item.transaction.id,
            item.transaction.discountAmount
        );
        cylinderMap.set(key, existing);
    });

    const b2bDiscountSeen = new Set<string>();
    b2bItems.forEach((item) => {
        // Opening cylinder dues must not inflate sold qty / revenue
        if (isOpeningDuesSaleItem(item.transaction, item)) return;
        // A unified SALE also carries empty returns and buybacks — those are returns, not sales
        if (isB2bReturnOrBuybackLine(item)) return;

        const qty = Number(item.quantity);
        const revenue = Number(item.totalPrice) - discountOnce(
            b2bDiscountSeen,
            item.transaction.id,
            item.transaction.discountAmount
        );
        if (item.cylinderType) {
            const { key, name, rawType } = resolveCylinderVariantGroup(
                item.cylinderType,
                item.cylinderVariantKey,
                typeLabels
            );
            const existing = cylinderMap.get(key) || { name, rawType, qty: 0, revenue: 0 };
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

    const cylinders: ProductsSoldItem[] = Array.from(cylinderMap.values()).map((data) => ({
        name: data.name,
        type: 'Cylinder',
        rawType: data.rawType,
        quantity: data.qty,
        revenue: data.revenue,
    }));
    const accessories: ProductsSoldItem[] = Array.from(accessoryMap.entries()).map(([name, data]) => ({
        name,
        type: 'Accessory',
        rawType: name,
        quantity: data.qty,
        revenue: data.revenue,
    }));

    return [...cylinders, ...accessories];
}
