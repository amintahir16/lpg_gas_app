import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere, belongsToActiveRegion } from '@/lib/region';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { partitionVendorPayments } from '@/lib/vendor-balance-discount';

// GET all vendors or filter by category
// NOTE: Vendor entities are REGION-SCOPED — each region (branch) owns its own
// vendors. The purchase_entries / payments aggregates are also region-scoped
// so totals reflect activity in the currently-selected region only.
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const regionScope = regionScopedWhere(regionId);

    const { searchParams } = new URL(request.url);
    const categoryId = searchParams.get('categoryId');
    const search = searchParams.get('search') || '';

    const where: any = {
      isActive: true,
      ...regionScope,
    };

    if (categoryId) {
      where.categoryId = categoryId;
    }

    if (search) {
      where.OR = [
        { companyName: { contains: search, mode: 'insensitive' } },
        { vendorCode: { contains: search, mode: 'insensitive' } },
      ];
    }

    const vendors = await prisma.vendor.findMany({
      where,
      include: {
        category: true,
        purchase_entries: {
          where: regionScope,
          select: {
            totalPrice: true,
            status: true
          }
        },
        payments: {
          where: {
            status: 'COMPLETED',
            ...regionScope,
          },
          select: {
            amount: true,
            method: true,
            reference: true,
            status: true,
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Calculate totals for each vendor
    const vendorsWithTotals = vendors.map(vendor => {
      const totalPurchases = vendor.purchase_entries
        .filter((p) => p.status !== 'CANCELLED')
        .reduce((sum, p) => sum + Number(p.totalPrice), 0);

      const { cashPaidTotal, discountTotal, settledTotal } = partitionVendorPayments(vendor.payments);

      const totalBalance = totalPurchases - settledTotal;

      return {
        ...vendor,
        totalPurchases,
        totalPaid: cashPaidTotal,
        totalDiscounts: discountTotal,
        totalBalance,
        purchase_entries: undefined,
        payments: undefined
      };
    });

    return NextResponse.json({ vendors: vendorsWithTotals });
  } catch (error) {
    console.error('Error fetching vendors:', error);
    return NextResponse.json(
      { error: 'Failed to fetch vendors' },
      { status: 500 }
    );
  }
}

// POST - Create new vendor
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);

    const body = await request.json();
    const { name, categoryId, contactPerson, phone, email, address } = body;

    if (!name || !categoryId) {
      return NextResponse.json(
        { error: 'Name and category are required' },
        { status: 400 }
      );
    }

    // The category must exist and belong to the active region — otherwise a
    // crafted request could attach a vendor to another region's category.
    const category = await prisma.vendorCategoryConfig.findUnique({
      where: { id: categoryId },
      select: { regionId: true }
    });
    if (!category || !belongsToActiveRegion(category.regionId, regionId)) {
      return NextResponse.json(
        { error: 'Category not found in the active region' },
        { status: 400 }
      );
    }

    // Generate vendor code (codes stay globally unique across regions).
    // Loop guards against collisions left behind by per-region duplication.
    const count = await prisma.vendor.count();
    let vendorCode = '';
    for (let next = count + 1; ; next++) {
      vendorCode = `VND-${String(next).padStart(5, '0')}`;
      const taken = await prisma.vendor.findUnique({
        where: { vendorCode },
        select: { id: true }
      });
      if (!taken) break;
    }

    const vendor = await prisma.vendor.create({
      data: {
        vendorCode,
        companyName: name,
        categoryId,
        contactPerson,
        phone,
        email,
        address,
        ...(regionId ? { regionId } : {})
      },
      include: {
        category: true
      }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_CREATED,
      entityType: 'VENDOR',
      entityId: vendor.id,
      details: `Created vendor "${vendor.companyName}" (${vendor.vendorCode})`,
      link: `/vendors/${vendor.id}`,
      regionId,
      metadata: {
        vendorId: vendor.id,
        vendorCode: vendor.vendorCode,
        companyName: vendor.companyName,
        categoryId: vendor.categoryId,
      },
    });

    return NextResponse.json({ vendor }, { status: 201 });
  } catch (error) {
    console.error('Error creating vendor:', error);
    return NextResponse.json(
      { error: 'Failed to create vendor' },
      { status: 500 }
    );
  }
}

// PUT - Update vendor
export async function PUT(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { id, name, contactPerson, phone, email, address, isActive } = body;

    if (!id) {
      return NextResponse.json(
        { error: 'Vendor ID is required' },
        { status: 400 }
      );
    }

    const regionId = getActiveRegionId(request);
    const existing = await prisma.vendor.findUnique({
      where: { id },
      select: { regionId: true, companyName: true, vendorCode: true }
    });
    if (!existing || !belongsToActiveRegion(existing.regionId, regionId)) {
      return NextResponse.json({ error: 'Vendor not found' }, { status: 404 });
    }

    const updateData: any = {};
    if (name !== undefined) {
      updateData.companyName = name;
    }
    if (contactPerson !== undefined) updateData.contactPerson = contactPerson;
    if (phone !== undefined) updateData.phone = phone;
    if (email !== undefined) updateData.email = email;
    if (address !== undefined) updateData.address = address;
    if (isActive !== undefined) updateData.isActive = isActive;

    const vendor = await prisma.vendor.update({
      where: { id },
      data: updateData,
      include: {
        category: true
      }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_UPDATED,
      entityType: 'VENDOR',
      entityId: vendor.id,
      details: `Updated vendor "${vendor.companyName}" (${vendor.vendorCode})`,
      link: `/vendors/${vendor.id}`,
      regionId,
      metadata: {
        vendorId: vendor.id,
        vendorCode: vendor.vendorCode,
        companyName: vendor.companyName,
      },
    });

    return NextResponse.json({ vendor });
  } catch (error) {
    console.error('Error updating vendor:', error);
    return NextResponse.json(
      { error: 'Failed to update vendor' },
      { status: 500 }
    );
  }
}

// DELETE - Delete vendor
export async function DELETE(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Vendor ID is required' },
        { status: 400 }
      );
    }

    const regionId = getActiveRegionId(request);
    const existing = await prisma.vendor.findUnique({
      where: { id },
      select: {
        regionId: true,
        companyName: true,
        vendorCode: true,
        purchase_entries: {
          where: { status: { not: 'CANCELLED' } },
          select: { totalPrice: true }
        },
        payments: {
          where: { status: 'COMPLETED' },
          select: { amount: true }
        }
      }
    });
    if (!existing || !belongsToActiveRegion(existing.regionId, regionId)) {
      return NextResponse.json({ error: 'Vendor not found' }, { status: 404 });
    }

    const totalPurchases = existing.purchase_entries.reduce((sum, p) => sum + Number(p.totalPrice), 0);
    const totalPayments = existing.payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const netBalance = Math.round(totalPayments - totalPurchases);

    if (netBalance !== 0) {
      return NextResponse.json(
        {
          error: `Cannot delete vendor with an unsettled balance of ${netBalance < 0 ? `-Rs ${Math.abs(netBalance).toLocaleString('en-PK')}` : `Rs ${netBalance.toLocaleString('en-PK')}`}. All balances must be exactly Rs 0 (settled or cleared) before deletion.`
        },
        { status: 400 }
      );
    }

    // Soft delete
    await prisma.vendor.update({
      where: { id },
      data: { isActive: false }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_DELETED,
      entityType: 'VENDOR',
      entityId: id,
      details: `Deleted vendor "${existing.companyName}" (${existing.vendorCode})`,
      link: `/vendors/${id}`,
      regionId,
      metadata: {
        vendorId: id,
        vendorCode: existing.vendorCode,
        companyName: existing.companyName,
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting vendor:', error);
    return NextResponse.json(
      { error: 'Failed to delete vendor' },
      { status: 500 }
    );
  }
}

