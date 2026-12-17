import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getCylinderTypeDisplayName, normalizeTypeName } from '@/lib/cylinder-utils';
import {
  buildCylinderVariantKey,
  normalizeVariantTypeNameLower,
  parseCylinderVariantKey,
} from '@/lib/cylinder-variant-key';
import {
  b2bItemVariantKey,
  formatB2bVariantKeyForReport,
} from '@/lib/b2b-transaction-item-variant';
import {
  categorizeB2bReportItems,
  computeB2bCylinderHistory,
  CylinderLineMovement,
  parseFilterEndDate,
  parseFilterStartDate,
} from '@/lib/b2b-ledger-timeline';
import { adoptLegacyB2bCustomerIfNeeded, getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { prismaB2bCustomerHeldCylinderWhere } from '@/lib/b2b-customer-cylinder-location';

function normalizeItemVariantKey(item: {
  cylinderVariantKey?: string | null;
  cylinderType?: string | null;
}): string | null {
  const rawKey = b2bItemVariantKey(item);
  if (!rawKey) return null;
  const parsed = parseCylinderVariantKey(rawKey);
  if (!parsed) return rawKey;
  return buildCylinderVariantKey({
    cylinderType: parsed.cylinderType,
    typeName: parsed.normalizedTypeNameLower,
    capacity: parsed.capacity,
  });
}

function formatCylinderDueDisplayName(params: {
  cylinderType: string;
  normalizedTypeNameLower: string | null;
  capacity: number | null;
}): string {
  const normalizedTypeName = normalizeTypeName(params.normalizedTypeNameLower);
  const trimmedTypeName = normalizedTypeName ? String(normalizedTypeName).trim() : '';

  if (trimmedTypeName && trimmedTypeName !== '' && trimmedTypeName !== 'Cylinder') {
    return `${trimmedTypeName} (${params.capacity !== null ? params.capacity : 'N/A'}kg)`;
  }
  if (params.capacity !== null) {
    return `Cylinder (${params.capacity}kg)`;
  }
  return getCylinderTypeDisplayName(params.cylinderType);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const regionId = getActiveRegionId(request);
    const { id: customerId } = await params;
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    await adoptLegacyB2bCustomerIfNeeded(customerId, regionId);

    // Get customer to find their name for location matching (region-scoped)
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, type: 'B2B', ...regionScopedWhere(regionId) },
      select: { name: true }
    });

    if (!customer) {
      return NextResponse.json(
        { error: 'Customer not found' },
        { status: 404 }
      );
    }

    // Get cylinders with this customer grouped by cylinderType, typeName, and capacity (region-scoped)
    const cylinderDues = await prisma.cylinder.groupBy({
      by: ['cylinderType', 'typeName', 'capacity'],
      where: {
        currentStatus: 'WITH_CUSTOMER',
        ...prismaB2bCustomerHeldCylinderWhere({
          customerId,
          customerName: customer.name,
        }),
        ...regionScopedWhere(regionId),
      },
      _count: {
        id: true
      }
    });

    // Non-voided buyback stats only, scoped by the same UTC-safe date filters used by ledger/PDF
    const transactionWhere: Record<string, unknown> = {
      customerId,
      voided: false,
      ...regionScopedWhere(regionId),
    };
    const filterStart = parseFilterStartDate(startDate);
    const filterEnd = parseFilterEndDate(endDate);
    if (filterStart || filterEnd) {
      const dateFilter: { gte?: Date; lte?: Date } = {};
      if (filterStart) dateFilter.gte = filterStart;
      if (filterEnd) dateFilter.lte = filterEnd;
      transactionWhere.date = dateFilter;
    }

    const buybackItems = await prisma.b2BTransactionItem.findMany({
      where: {
        OR: [
          { buybackRate: { not: null } },
          { remainingKg: { gt: 0 } },
          { buybackTotal: { gt: 0 } },
        ],
        transaction: transactionWhere,
      },
      select: {
        cylinderType: true,
        cylinderVariantKey: true,
        remainingKg: true,
        quantity: true,
        totalPrice: true,
        buybackTotal: true,
        buybackRate: true,
        returnedCondition: true,
      },
    });

    // Aggregate buybacks strictly by canonical variantKey so same-capacity variants
    // (e.g. Standard 15kg vs Other 15kg) never cross-contaminate or double-count.
    const cumulativeStats = new Map<string, { buybackWeight: number; buybackCredit: number }>();

    buybackItems.forEach((item) => {
      const hasBuybackData = Boolean(item.remainingKg && Number(item.remainingKg) > 0);
      const hasBuybackTotal = Boolean(item.buybackTotal && Number(item.buybackTotal) > 0);
      const hasBuybackRateSet = item.buybackRate !== null && item.buybackRate !== undefined;
      const isExplicitEmptyReturn = item.returnedCondition === 'EMPTY';
      const isBuyback = hasBuybackData || hasBuybackTotal || (hasBuybackRateSet && !isExplicitEmptyReturn);
      if (!isBuyback) return;

      const variantKey = normalizeItemVariantKey(item);
      if (!variantKey) return;

      const stats = cumulativeStats.get(variantKey) || {
        buybackWeight: 0,
        buybackCredit: 0,
      };
      const qty = item.quantity ? Number(item.quantity) : 0;

      if (item.remainingKg && Number(item.remainingKg) > 0) {
        stats.buybackWeight += Number(item.remainingKg) * qty;
      }
      const credit = Number(item.totalPrice || item.buybackTotal) || 0;
      if (credit > 0) {
        stats.buybackCredit += credit;
      }

      cumulativeStats.set(variantKey, stats);
    });

    type ProcessedDue = {
      cylinderType: string;
      variantKey: string;
      displayName: string;
      count: number;
      buybackWeight: number;
      buybackCredit: number;
    };

    const duesMap = new Map<string, ProcessedDue>();

    for (const stat of cylinderDues) {
      const capacity =
        stat.capacity !== null && stat.capacity !== undefined ? Number(stat.capacity) : null;
      const normalizedTypeNameLower = normalizeVariantTypeNameLower(stat.typeName);
      const variantKey = buildCylinderVariantKey({
        cylinderType: stat.cylinderType,
        typeName: normalizedTypeNameLower,
        capacity,
      });

      const existing = duesMap.get(variantKey);
      if (existing) {
        existing.count += stat._count.id;
      } else {
        duesMap.set(variantKey, {
          cylinderType: stat.cylinderType,
          variantKey,
          displayName: formatCylinderDueDisplayName({
            cylinderType: stat.cylinderType,
            normalizedTypeNameLower,
            capacity,
          }),
          count: stat._count.id,
          buybackWeight: 0,
          buybackCredit: 0,
        });
      }
    }

    // Attach each variant's buyback stats exactly once, and create a count=0 entry
    // for variants that had buybacks but currently have 0 cylinders held.
    cumulativeStats.forEach((stats, variantKey) => {
      const existing = duesMap.get(variantKey);
      if (existing) {
        existing.buybackWeight += stats.buybackWeight;
        existing.buybackCredit += stats.buybackCredit;
      } else {
        const parsed = parseCylinderVariantKey(variantKey);
        duesMap.set(variantKey, {
          cylinderType: parsed?.cylinderType || variantKey,
          variantKey,
          displayName: formatB2bVariantKeyForReport(variantKey),
          count: 0,
          buybackWeight: stats.buybackWeight,
          buybackCredit: stats.buybackCredit,
        });
      }
    });

    const dues = Array.from(duesMap.values());
    dues.sort((a, b) => a.displayName.localeCompare(b.displayName));

    let periodCylinderDues: Array<{
      cylinderType: string;
      variantKey: string;
      displayName: string;
      count: number;
      openingHeld: number;
      delivered: number;
      returned: number;
    }> | null = null;

    if (filterEnd) {
      const allTxs = await prisma.b2BTransaction.findMany({
        where: { customerId, voided: false, ...regionScopedWhere(regionId) },
        include: { items: true },
      });

      const uniqueCylinderTypes = new Set<string>();
      allTxs.forEach((tx) => {
        tx.items.forEach((item) => {
          if (item.cylinderType) uniqueCylinderTypes.add(item.cylinderType);
        });
      });

      const cylinderTypeMap = new Map<
        string,
        { typeName: string | null; capacity: number | null }
      >();
      if (uniqueCylinderTypes.size > 0) {
        const cylinders = await prisma.cylinder.findMany({
          where: {
            cylinderType: { in: Array.from(uniqueCylinderTypes) },
            ...regionScopedWhere(regionId),
          },
          select: { cylinderType: true, typeName: true, capacity: true },
        });
        cylinders.forEach((c) => {
          if (!cylinderTypeMap.has(c.cylinderType)) {
            cylinderTypeMap.set(c.cylinderType, {
              typeName: c.typeName,
              capacity: c.capacity ? Number(c.capacity) : null,
            });
          }
        });
      }

      const mapLines = (
        items: Array<{
          cylinderType?: string | null;
          cylinderVariantKey?: string | null;
          quantity?: unknown;
          remainingKg?: unknown;
          totalPrice?: unknown;
          buybackTotal?: unknown;
        }>
      ): CylinderLineMovement[] =>
        items.reduce<CylinderLineMovement[]>((acc, item) => {
          const variantKey = normalizeItemVariantKey(item);
          if (!variantKey) return acc;
          acc.push({
            variantKey,
            quantity: item.quantity ? Number(item.quantity) : 0,
            remainingKg: item.remainingKg ? Number(item.remainingKg) : 0,
            totalPrice: Number(item.totalPrice || item.buybackTotal) || 0,
          });
          return acc;
        }, []);

      const periodStats = computeB2bCylinderHistory(
        allTxs,
        { startDate, endDate },
        (tx) => {
          const { saleItems, buybackItems, returnItems } = categorizeB2bReportItems(
            tx.items,
            tx
          );
          return {
            deliveries: mapLines(saleItems),
            buybacks: mapLines(buybackItems),
            returns: mapLines(returnItems),
          };
        }
      );

      periodCylinderDues = [];
      periodStats.forEach((stats, variantKey) => {
        if (stats.held > 0) {
          const parsed = parseCylinderVariantKey(variantKey);
          periodCylinderDues!.push({
            cylinderType: parsed?.cylinderType || variantKey,
            variantKey,
            displayName: formatB2bVariantKeyForReport(variantKey, cylinderTypeMap),
            count: stats.held,
            openingHeld: stats.openingHeld,
            delivered: stats.delivered,
            returned: stats.returned,
          });
        }
      });
      periodCylinderDues.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }

    return NextResponse.json({
      success: true,
      cylinderDues: dues,
      periodCylinderDues,
    });
  } catch (error) {
    console.error('Error fetching cylinder dues:', error);
    return NextResponse.json(
      { error: 'Failed to fetch cylinder dues' },
      { status: 500 }
    );
  }
}

