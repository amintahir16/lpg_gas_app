import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/apiAuth';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import {
  canUndoTransaction,
  TRANSACTION_UNDO_WINDOW_MESSAGE,
} from '@/lib/transaction-undo-window';
import { formatLooseGasActivityDetails } from '@/lib/loose-gas-pricing';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { notifyUserActivity } from '@/lib/superAdminNotifier';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { session } = auth;
    const regionId = getActiveRegionId(request);
    const { id } = await params;

    const body = await request.json().catch(() => ({}));
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 300)
        : null;

    if (!reason) {
      return NextResponse.json(
        { error: 'Please provide a reason for voiding this sale.' },
        { status: 400 },
      );
    }

    const existing = await prisma.looseGasSale.findFirst({
      where: { id, ...regionScopedWhere(regionId) },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Loose gas sale not found' }, { status: 404 });
    }
    if (existing.voided) {
      return NextResponse.json({ error: 'Sale is already voided' }, { status: 400 });
    }

    if (!canUndoTransaction(existing.createdAt, { role: session.user.role })) {
      return NextResponse.json(
        { error: TRANSACTION_UNDO_WINDOW_MESSAGE },
        { status: 403 },
      );
    }

    const voidedSale = await prisma.looseGasSale.update({
      where: { id: existing.id },
      data: {
        voided: true,
        voidedBy: session.user.id,
        voidedAt: new Date(),
        voidReason: reason,
      },
    });

    const activityRegionId = existing.regionId ?? regionId;
    try {
      const qtyKg = Number(existing.quantityKg);
      const rate = Number(existing.pricePerKg);
      const deliveryCharges = Number(existing.deliveryCharges || 0);
      const total = Number(existing.totalAmount);

      const details = formatLooseGasActivityDetails({
        action: 'VOIDED',
        billSno: existing.billSno,
        customerName: existing.customerName,
        quantityKg: qtyKg,
        pricePerKg: rate,
        deliveryCharges,
        totalAmount: total,
        paymentMethod: existing.paymentMethod,
        voidReason: reason,
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.LOOSE_GAS_SALE_VOIDED,
        entityType: 'LOOSE_GAS_SALE',
        entityId: existing.id,
        details,
        link: '/loose-gas',
        regionId: activityRegionId,
        metadata: {
          billSno: existing.billSno,
          customerName: existing.customerName,
          quantityKg: qtyKg,
          deliveryCharges,
          totalAmount: total,
          reason: reason || null,
        },
      });

      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: 'Loose gas sale voided',
        message: `${session.user.name || session.user.email} voided Loose Gas Sale Bill #${existing.billSno} (${qtyKg}kg, Rs ${total.toLocaleString()}) for ${existing.customerName}.${reason ? ` Reason: ${reason}.` : ''}`,
        link: '/loose-gas',
        priority: 'HIGH',
        regionId: activityRegionId,
        metadata: {
          domain: 'LOOSE_GAS_SALE_VOIDED',
          saleId: existing.id,
          billSno: existing.billSno,
          totalAmount: total,
        },
      });
    } catch (sideEffectError) {
      console.error('Loose gas undo post-commit side effects failed:', sideEffectError);
    }

    return NextResponse.json({
      success: true,
      sale: {
        id: voidedSale.id,
        voided: voidedSale.voided,
        voidedAt: voidedSale.voidedAt?.toISOString(),
        voidReason: voidedSale.voidReason,
      },
    });
  } catch (error) {
    console.error('Error voiding loose gas sale:', error);
    return NextResponse.json(
      { error: 'Failed to void loose gas sale' },
      { status: 500 },
    );
  }
}

