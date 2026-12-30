import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/apiAuth';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { normalizePaymentMethodKey } from '@/lib/payment-methods';
import {
  canUndoTransaction,
  TRANSACTION_UNDO_WINDOW_HOURS,
} from '@/lib/transaction-undo-window';
import {
  formatLooseGasActivityDetails,
  parseLooseGasDateAndTime,
} from '@/lib/loose-gas-pricing';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { notifyUserActivity } from '@/lib/superAdminNotifier';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { session } = auth;
    const regionId = getActiveRegionId(request);
    const isSuperAdmin = session.user.role === 'SUPER_ADMIN';
    const { id } = await params;

    const existing = await prisma.looseGasSale.findFirst({
      where: { id, ...regionScopedWhere(regionId) },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Loose gas sale not found' }, { status: 404 });
    }
    if (existing.voided) {
      return NextResponse.json(
        { error: 'Voided sales cannot be edited' },
        { status: 400 },
      );
    }

    if (!canUndoTransaction(existing.createdAt, { role: session.user.role })) {
      return NextResponse.json(
        {
          error: `This sale can no longer be edited. Admins may only edit within ${TRANSACTION_UNDO_WINDOW_HOURS} hours after the sale is recorded.`,
        },
        { status: 403 },
      );
    }

    const body = await request.json();
    const quantityKg = Number(body.quantityKg ?? existing.quantityKg);
    const pricePerKg = Number(body.pricePerKg ?? existing.pricePerKg);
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
      body.deliveryCharges !== undefined
        ? body.deliveryCharges === null || body.deliveryCharges === ''
          ? 0
          : Number(body.deliveryCharges)
        : Number(existing.deliveryCharges || 0);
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

    const parsedDates =
      body.date !== undefined || body.time !== undefined
        ? body.date !== undefined && body.time === undefined
          ? parseLooseGasDateAndTime(body.date, undefined)
          : body.date === undefined && body.time !== undefined
            ? parseLooseGasDateAndTime(existing.date.toISOString().slice(0, 10), body.time)
            : parseLooseGasDateAndTime(body.date, body.time)
        : { txDate: existing.date, txTime: existing.time };
    if (!parsedDates) {
      return NextResponse.json({ error: 'Invalid date or time format.' }, { status: 400 });
    }

    const roundedKg = Math.round(quantityKg * 100) / 100;
    const roundedRate = Math.round(pricePerKg * 100) / 100;
    const totalAmount = Math.round(totalAmountRaw * 100) / 100;
    const costPerKg = Number(existing.costPerKg || 0);
    const totalCost = Math.round(costPerKg * roundedKg * 100) / 100;
    const actualProfit = Math.round((totalAmount - totalCost) * 100) / 100;

    const methodKey =
      body.paymentMethod !== undefined
        ? normalizePaymentMethodKey(body.paymentMethod) || existing.paymentMethod
        : existing.paymentMethod;
    const customerName =
      body.customerName !== undefined
        ? typeof body.customerName === 'string' && body.customerName.trim()
          ? body.customerName.trim().slice(0, 120)
          : 'Walk-in Customer'
        : existing.customerName;
    const customerPhone =
      body.customerPhone !== undefined
        ? typeof body.customerPhone === 'string' && body.customerPhone.trim()
          ? body.customerPhone.trim().slice(0, 40)
          : null
        : existing.customerPhone;
    const notes =
      body.notes !== undefined
        ? typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim().slice(0, 500)
          : null
        : existing.notes;

    const updated = await prisma.looseGasSale.update({
      where: { id: existing.id },
      data: {
        date: parsedDates.txDate,
        time: parsedDates.txTime,
        customerName,
        customerPhone,
        quantityKg: roundedKg,
        pricePerKg: roundedRate,
        deliveryCharges,
        totalAmount,
        totalCost,
        actualProfit,
        paymentMethod: methodKey,
        notes,
      },
    });

    const activityRegionId = existing.regionId ?? regionId;
    try {
      const details = formatLooseGasActivityDetails({
        action: 'UPDATED',
        billSno: existing.billSno,
        customerName,
        quantityKg: roundedKg,
        pricePerKg: roundedRate,
        deliveryCharges,
        totalAmount,
        paymentMethod: methodKey,
        previous: {
          quantityKg: Number(existing.quantityKg),
          pricePerKg: Number(existing.pricePerKg),
          deliveryCharges: Number(existing.deliveryCharges || 0),
          totalAmount: Number(existing.totalAmount),
          paymentMethod: existing.paymentMethod,
          customerName: existing.customerName,
        },
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.LOOSE_GAS_SALE_UPDATED,
        entityType: 'LOOSE_GAS_SALE',
        entityId: updated.id,
        details,
        link: '/loose-gas',
        regionId: activityRegionId,
        metadata: {
          billSno: updated.billSno,
          previousTotal: Number(existing.totalAmount),
          newTotal: totalAmount,
          previousDeliveryCharges: Number(existing.deliveryCharges || 0),
          newDeliveryCharges: deliveryCharges,
          previousKg: Number(existing.quantityKg),
          newKg: roundedKg,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: 'Loose gas sale updated',
        message: `${session.user.name || session.user.email} updated Loose Gas Sale Bill #${updated.billSno} (${Number(existing.quantityKg)}kg → ${roundedKg}kg, Rs ${Number(existing.totalAmount).toLocaleString()} → Rs ${totalAmount.toLocaleString()}).`,
        link: '/loose-gas',
        priority: 'MEDIUM',
        regionId: activityRegionId,
        metadata: {
          domain: 'LOOSE_GAS_SALE_UPDATED',
          saleId: updated.id,
          billSno: updated.billSno,
        },
      });
    } catch (sideEffectError) {
      console.error('Loose gas edit post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json({
      id: updated.id,
      billSno: updated.billSno,
      date: updated.date.toISOString(),
      time: updated.time.toISOString(),
      customerName: updated.customerName,
      customerPhone: updated.customerPhone,
      quantityKg: Number(updated.quantityKg),
      pricePerKg: Number(updated.pricePerKg),
      deliveryCharges: Number(updated.deliveryCharges || 0),
      totalAmount: Number(updated.totalAmount),
      ...(isSuperAdmin
        ? {
            costPerKg: Number(updated.costPerKg),
            totalCost: Number(updated.totalCost),
            actualProfit: Number(updated.actualProfit),
          }
        : {}),
      paymentMethod: updated.paymentMethod,
      notes: updated.notes,
      updatedAt: updated.updatedAt.toISOString(),
    });
  } catch (error) {
    console.error('Error updating loose gas sale:', error);
    return NextResponse.json(
      { error: 'Failed to update loose gas sale' },
      { status: 500 },
    );
  }
}

