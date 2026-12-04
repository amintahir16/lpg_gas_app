import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere, belongsToActiveRegion } from '@/lib/region';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { partitionVendorPayments } from '@/lib/vendor-balance-discount';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const regionScope = regionScopedWhere(regionId);
    const { id } = await params;

    const vendor = await prisma.vendor.findUnique({
      where: { id },
      include: {
        category: true,
        inventories: {
          where: { status: 'IN_STOCK', ...regionScope },
          orderBy: { createdAt: 'desc' }
        },
        purchase_entries: {
          where: regionScope,
          include: {
            purchaseBatch: {
              select: {
                id: true,
                status: true,
                basePricePer11_8kg: true,
                notes: true,
                undoReason: true,
                undoneAt: true,
                undoneBy: true,
              },
            },
          },
          orderBy: { purchaseDate: 'desc' }
        },
        payments: {
          where: regionScope,
          orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        }
      }
    });

    if (!vendor || !belongsToActiveRegion(vendor.regionId, regionId)) {
      return NextResponse.json(
        { error: 'Vendor not found' },
        { status: 404 }
      );
    }

    // Active (non-cancelled) purchases drive balances; cancelled/undone remain in history.
    const activePurchaseEntries = vendor.purchase_entries.filter(
      (p) => p.status !== 'CANCELLED'
    );

    // Calculate purchase-related totals
    const totalPurchases = activePurchaseEntries.reduce(
      (sum, p) => sum + Number(p.totalPrice), 0
    );

    // Calculate purchase-related payments (simplified since purchase_entries don't have payments relation)
    const totalPurchasePayments = 0; // Purchase entries don't have direct payment relations

    // Calculate active direct payments (completed only), separating cash payments from balance discounts
    const activePayments = vendor.payments.filter((p) => p.status === 'COMPLETED');
    const {
      cashPaidTotal,
      discountTotal,
      settledTotal,
    } = partitionVendorPayments(activePayments);

    // Total payments = purchase payments + direct payments (including balance discounts for net settlement)
    const totalPaid = totalPurchasePayments + settledTotal;

    // Outstanding balance = (cash payments + discounts) - total purchases
    // Negative = you owe vendor, Positive = vendor owes you
    const outstandingBalance = totalPaid - totalPurchases;

    return NextResponse.json({
      vendor: {
        ...vendor,
        financialSummary: {
          totalPurchases,
          totalPaid: cashPaidTotal,
          totalDiscounts: discountTotal,
          totalSettled: totalPaid,
          outstandingBalance,
          cashIn: cashPaidTotal,
          cashOut: totalPurchases,
          netBalance: outstandingBalance,
          purchasePayments: totalPurchasePayments,
          directPayments: cashPaidTotal
        }
      }
    });
  } catch (error) {
    console.error('Error fetching vendor:', error);
    return NextResponse.json(
      { error: 'Failed to fetch vendor' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const body = await request.json();
    const { name, contactPerson, phone, email, address } = body;

    // Validate required fields
    if (!name || name.trim() === '') {
      return NextResponse.json(
        { error: 'Vendor name is required' },
        { status: 400 }
      );
    }

    // Check if vendor exists and belongs to the active region
    const regionId = getActiveRegionId(request);
    const existingVendor = await prisma.vendor.findUnique({
      where: { id }
    });

    if (!existingVendor || !belongsToActiveRegion(existingVendor.regionId, regionId)) {
      return NextResponse.json(
        { error: 'Vendor not found' },
        { status: 404 }
      );
    }

    // Update vendor
    const updatedVendor = await prisma.vendor.update({
      where: { id },
      data: {
        companyName: name.trim(),
        contactPerson: contactPerson?.trim() || null,
        phone: phone?.trim() || null,
        email: email?.trim() || null,
        address: address?.trim() || null,
        updatedAt: new Date()
      }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_UPDATED,
      entityType: 'VENDOR',
      entityId: updatedVendor.id,
      details: `Updated vendor "${updatedVendor.companyName}" (${updatedVendor.vendorCode})`,
      link: `/vendors/${updatedVendor.id}`,
      regionId,
      metadata: {
        vendorId: updatedVendor.id,
        vendorCode: updatedVendor.vendorCode,
        companyName: updatedVendor.companyName,
      },
    });

    return NextResponse.json({
      message: 'Vendor updated successfully',
      vendor: updatedVendor
    });

  } catch (error) {
    console.error('Error updating vendor:', error);
    return NextResponse.json(
      { error: 'Failed to update vendor' },
      { status: 500 }
    );
  }
}

