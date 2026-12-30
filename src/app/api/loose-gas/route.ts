import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/apiAuth';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { resolveFinancialPeriod } from '@/lib/financial-period';
import { buildPaymentMethodTotals, normalizePaymentMethodKey } from '@/lib/payment-methods';
import {
  canUndoTransaction,
  transactionUndoWindowRemainingMs,
} from '@/lib/transaction-undo-window';
import {
  formatLooseGasActivityDetails,
  parseLooseGasDateAndTime,
  resolveLooseGasPricing,
  safeLooseGasQuery,
} from '@/lib/loose-gas-pricing';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { notifyUserActivity } from '@/lib/superAdminNotifier';
import { userDisplayName } from '@/lib/dashboard-sales-activities';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const regionId = getActiveRegionId(request);
    const regionScope = regionScopedWhere(regionId);
    const isSuperAdmin = auth.session.user.role === 'SUPER_ADMIN';

    const { searchParams } = new URL(request.url);
    const resolved = resolveFinancialPeriod({
      period: searchParams.get('period'),
      date: searchParams.get('date'),
      month: searchParams.get('month'),
      year: searchParams.get('year'),
    });
    const search = (searchParams.get('search') || '').trim();
    const paymentMethodParam = (searchParams.get('paymentMethod') || '').trim();
    const includeVoided = searchParams.get('includeVoided') === 'true';

    const where: Prisma.LooseGasSaleWhereInput = {
      ...regionScope,
      ...(resolved.period !== 'all'
        ? { date: { gte: resolved.startDate, lte: resolved.endDate } }
        : {}),
      ...(!includeVoided ? { voided: false } : {}),
    };

    if (paymentMethodParam && paymentMethodParam.toUpperCase() !== 'ALL') {
      const norm = normalizePaymentMethodKey(paymentMethodParam) || paymentMethodParam.toUpperCase();
      where.paymentMethod = { equals: norm, mode: 'insensitive' };
    }

    if (search) {
      where.OR = [
        { billSno: { contains: search, mode: 'insensitive' } },
        { customerName: { contains: search, mode: 'insensitive' } },
        { customerPhone: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ];
    }

    const sales = await safeLooseGasQuery(
      'loose_gas_sales.list',
      () =>
        prisma.looseGasSale.findMany({
          where,
          orderBy: [{ date: 'desc' }, { time: 'desc' }, { createdAt: 'desc' }],
        }),
      [],
    );

    const userIds = Array.from(
      new Set(
        sales
          .flatMap((s) => [s.createdBy, s.voidedBy])
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const users =
      userIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true, firstName: true, lastName: true, email: true },
          })
        : [];
    const userNameById = new Map(
      users.map((u) => [u.id, userDisplayName(u) || 'Staff'] as const),
    );

    const activeSales = sales.filter((s) => !s.voided);
    const totalKg = activeSales.reduce((sum, s) => sum + Number(s.quantityKg || 0), 0);
    const totalDeliveryCharges = activeSales.reduce((sum, s) => sum + Number(s.deliveryCharges || 0), 0);
    const totalRevenue = activeSales.reduce((sum, s) => sum + Number(s.totalAmount || 0), 0);
    const totalCost = activeSales.reduce((sum, s) => sum + Number(s.totalCost || 0), 0);
    const totalProfit = activeSales.reduce((sum, s) => sum + Number(s.actualProfit || 0), 0);
    const saleCount = activeSales.length;
    const avgRatePerKg =
      totalKg > 0
        ? Math.round(((totalRevenue - totalDeliveryCharges) / totalKg) * 100) / 100
        : 0;

    const byPaymentMethod = buildPaymentMethodTotals({
      collections: activeSales.map((s) => ({
        method: s.paymentMethod,
        amount: Number(s.totalAmount || 0),
      })),
    });

    const rows = sales.map((s) => {
      const canModify =
        !s.voided && canUndoTransaction(s.createdAt, { role: auth.session.user.role });
      const remainingMs =
        !s.voided && !isSuperAdmin ? transactionUndoWindowRemainingMs(s.createdAt) : 0;

      return {
        id: s.id,
        billSno: s.billSno,
        date: s.date.toISOString(),
        time: s.time.toISOString(),
        customerName: s.customerName,
        customerPhone: s.customerPhone,
        quantityKg: Number(s.quantityKg),
        pricePerKg: Number(s.pricePerKg),
        deliveryCharges: Number(s.deliveryCharges || 0),
        totalAmount: Number(s.totalAmount),
        ...(isSuperAdmin
          ? {
              costPerKg: Number(s.costPerKg),
              totalCost: Number(s.totalCost),
              actualProfit: Number(s.actualProfit),
            }
          : {}),
        paymentMethod: s.paymentMethod,
        notes: s.notes,
        createdBy: s.createdBy,
        recordedByName: userNameById.get(s.createdBy) || 'Staff',
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        voided: s.voided,
        voidedByName: s.voidedBy ? userNameById.get(s.voidedBy) || 'Staff' : null,
        voidedAt: s.voidedAt ? s.voidedAt.toISOString() : null,
        voidReason: s.voidReason,
        canModify,
        undoWindowRemainingMs: remainingMs,
      };
    });

    return NextResponse.json({
      sales: rows,
      summary: {
        totalKg: Math.round(totalKg * 100) / 100,
        totalDeliveryCharges: Math.round(totalDeliveryCharges * 100) / 100,
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        saleCount,
        avgRatePerKg,
        ...(isSuperAdmin
          ? {
              totalCost: Math.round(totalCost * 100) / 100,
              totalProfit: Math.round(totalProfit * 100) / 100,
            }
          : {}),
      },
      byPaymentMethod,
      period: resolved.period,
      label: resolved.label,
    });
  } catch (error) {
    console.error('Error fetching loose gas sales:', error);
    return NextResponse.json(
      { error: 'Failed to fetch loose gas sales' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { session } = auth;
    const regionId = getActiveRegionId(request);
    const isSuperAdmin = session.user.role === 'SUPER_ADMIN';
    const body = await request.json();

    const quantityKg = Number(body.quantityKg);
    const pricePerKg = Number(body.pricePerKg);
    if (!Number.isFinite(quantityKg) || quantityKg <= 0) {
      return NextResponse.json(
        { error: 'Quantity (kg) must be greater than zero.' },
        { status: 400 },
      );
    }
    if (!Number.isFinite(pricePerKg) || pricePerKg <= 0) {
      return NextResponse.json(
        { error: 'Selling rate per kg must be greater than zero.' },
        { status: 400 },
      );
    }

    const deliveryChargesRaw =
      body.deliveryCharges !== undefined &&
      body.deliveryCharges !== null &&
      body.deliveryCharges !== ''
        ? Number(body.deliveryCharges)
        : 0;
    if (!Number.isFinite(deliveryChargesRaw) || deliveryChargesRaw < 0) {
      return NextResponse.json(
        { error: 'Delivery charges cannot be negative.' },
        { status: 400 },
      );
    }
    const deliveryCharges = Math.round(deliveryChargesRaw * 100) / 100;

    const totalAmountRaw =
      body.totalAmount !== undefined && body.totalAmount !== null && body.totalAmount !== ''
        ? Number(body.totalAmount)
        : Math.round(quantityKg * pricePerKg) + deliveryCharges;
    if (!Number.isFinite(totalAmountRaw) || totalAmountRaw <= 0) {
      return NextResponse.json(
        { error: 'Total amount must be greater than zero.' },
        { status: 400 },
      );
    }
    if (totalAmountRaw <= deliveryCharges) {
      return NextResponse.json(
        { error: 'Total amount must be greater than delivery charges.' },
        { status: 400 },
      );
    }

    const roundedKg = Math.round(quantityKg * 100) / 100;
    const roundedRate = Math.round(pricePerKg * 100) / 100;
    const totalAmount = Math.round(totalAmountRaw * 100) / 100;

    const parsedDates = parseLooseGasDateAndTime(body.date, body.time);
    if (!parsedDates) {
      return NextResponse.json(
        { error: 'Invalid date or time format.' },
        { status: 400 },
      );
    }

    const methodKey = normalizePaymentMethodKey(body.paymentMethod) || 'CASH';
    const customerName =
      typeof body.customerName === 'string' && body.customerName.trim()
        ? body.customerName.trim().slice(0, 120)
        : 'Walk-in Customer';
    const customerPhone =
      typeof body.customerPhone === 'string' && body.customerPhone.trim()
        ? body.customerPhone.trim().slice(0, 40)
        : null;
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim().slice(0, 500)
        : null;

    // Server-side cost snapshot from last active gas vendor purchase (or plant price fallback)
    const pricing = await resolveLooseGasPricing(regionId);
    const costPerKg = pricing.costPerKg;
    const totalCost = Math.round(costPerKg * roundedKg * 100) / 100;
    const actualProfit = Math.round((totalAmount - totalCost) * 100) / 100;

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('loose_gas_bill_sno'), hashtext(${regionId ?? 'GLOBAL'}))`;
      const maxRows = regionId
        ? await tx.$queryRaw<Array<{ max_no: number | null }>>`
            SELECT MAX(CAST("billSno" AS INTEGER)) AS max_no
            FROM "loose_gas_sales"
            WHERE "regionId" = ${regionId}
              AND "billSno" ~ '^[0-9]+$'
          `
        : await tx.$queryRaw<Array<{ max_no: number | null }>>`
            SELECT MAX(CAST("billSno" AS INTEGER)) AS max_no
            FROM "loose_gas_sales"
            WHERE "billSno" ~ '^[0-9]+$'
          `;
      const maxBillNo = Number(maxRows[0]?.max_no || 0);
      const billSno = String(maxBillNo + 1);

      return tx.looseGasSale.create({
        data: {
          billSno,
          date: parsedDates.txDate,
          time: parsedDates.txTime,
          customerName,
          customerPhone,
          quantityKg: roundedKg,
          pricePerKg: roundedRate,
          deliveryCharges,
          totalAmount,
          costPerKg,
          totalCost,
          actualProfit,
          paymentMethod: methodKey,
          notes,
          createdBy: session.user.id,
          ...(regionId ? { regionId } : {}),
        },
      });
    });

    try {
      const details = formatLooseGasActivityDetails({
        action: 'CREATED',
        billSno: created.billSno,
        customerName,
        quantityKg: roundedKg,
        pricePerKg: roundedRate,
        deliveryCharges,
        totalAmount,
        paymentMethod: methodKey,
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.LOOSE_GAS_SALE_CREATED,
        entityType: 'LOOSE_GAS_SALE',
        entityId: created.id,
        details,
        link: '/loose-gas',
        regionId,
        metadata: {
          billSno: created.billSno,
          customerName,
          quantityKg: roundedKg,
          pricePerKg: roundedRate,
          deliveryCharges,
          totalAmount,
          paymentMethod: methodKey,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: 'New loose gas sale',
        message: `${session.user.name || session.user.email} sold ${roundedKg}kg loose gas for Rs ${totalAmount.toLocaleString()}${deliveryCharges > 0 ? ` (incl. Rs ${deliveryCharges.toLocaleString()} delivery)` : ''} to ${customerName} (Bill #${created.billSno}).`,
        link: '/loose-gas',
        priority: 'MEDIUM',
        regionId,
        metadata: {
          domain: 'LOOSE_GAS_SALE',
          saleId: created.id,
          billSno: created.billSno,
          quantityKg: roundedKg,
          deliveryCharges,
          totalAmount,
        },
      });
    } catch (sideEffectError) {
      console.error('Loose gas sale post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json(
      {
        id: created.id,
        billSno: created.billSno,
        date: created.date.toISOString(),
        time: created.time.toISOString(),
        customerName: created.customerName,
        customerPhone: created.customerPhone,
        quantityKg: Number(created.quantityKg),
        pricePerKg: Number(created.pricePerKg),
        deliveryCharges: Number(created.deliveryCharges || 0),
        totalAmount: Number(created.totalAmount),
        ...(isSuperAdmin
          ? {
              costPerKg: Number(created.costPerKg),
              totalCost: Number(created.totalCost),
              actualProfit: Number(created.actualProfit),
            }
          : {}),
        paymentMethod: created.paymentMethod,
        notes: created.notes,
        createdAt: created.createdAt.toISOString(),
      },
      { status: 201 },
    );
  } catch (error) {
    console.error('Error creating loose gas sale:', error);
    return NextResponse.json(
      { error: 'Failed to create loose gas sale' },
      { status: 500 },
    );
  }
}

