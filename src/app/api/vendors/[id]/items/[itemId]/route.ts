import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { isCylinderOrGasVendorCategory } from '@/lib/vendor-categories';

// PUT - Update vendor item
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const { id, itemId } = await params;
    const body = await request.json();
    const { name, description, category } = body;
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    const trimmedCategory = typeof category === 'string' ? category.trim() : '';
    const trimmedDescription = typeof description === 'string' ? description.trim() : '';

    // Validate required fields
    if (!trimmedName) {
      return NextResponse.json(
        { error: 'Item name is required' },
        { status: 400 }
      );
    }

    // Check if item exists and belongs to vendor (region-scoped)
    const existingItem = await prisma.vendorInventory.findFirst({
      where: {
        id: itemId,
        vendorId: id,
        ...regionScopedWhere(regionId),
      },
      include: {
        vendor: {
          select: {
            category: { select: { slug: true, name: true } },
          },
        },
      },
    });

    if (!existingItem) {
      return NextResponse.json(
        { error: 'Item not found' },
        { status: 404 }
      );
    }

    const isCylinderOrGas = isCylinderOrGasVendorCategory(
      existingItem.vendor?.category?.slug,
      existingItem.vendor?.category?.name,
    );

    if (!isCylinderOrGas && !trimmedCategory) {
      return NextResponse.json(
        { error: 'Both item name and category are required for this vendor category' },
        { status: 400 }
      );
    }

    // Update item
    const updatedItem = await prisma.vendorInventory.update({
      where: { id: itemId },
      data: {
        name: trimmedName,
        description: trimmedDescription || null,
        category: trimmedCategory || 'General',
        updatedAt: new Date()
      }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_ITEM_UPDATED,
      entityType: 'VENDOR_INVENTORY',
      entityId: updatedItem.id,
      details: `Updated vendor item "${updatedItem.name}"`,
      link: `/vendors/${id}`,
      regionId,
      metadata: {
        vendorId: id,
        itemId: updatedItem.id,
        name: updatedItem.name,
      },
    });

    return NextResponse.json({
      message: 'Item updated successfully',
      item: updatedItem
    });

  } catch (error) {
    console.error('Error updating vendor item:', error);
    return NextResponse.json(
      { error: 'Failed to update item' },
      { status: 500 }
    );
  }
}

// DELETE - Delete vendor item
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const { id, itemId } = await params;

    // Check if item exists and belongs to vendor (region-scoped)
    const existingItem = await prisma.vendorInventory.findFirst({
      where: {
        id: itemId,
        vendorId: id,
        ...regionScopedWhere(regionId),
      }
    });

    if (!existingItem) {
      return NextResponse.json(
        { error: 'Item not found' },
        { status: 404 }
      );
    }

    // Delete item
    await prisma.vendorInventory.delete({
      where: { id: itemId }
    });

    await logActivity({
      userId: session.user.id,
      action: ActivityAction.VENDOR_ITEM_DELETED,
      entityType: 'VENDOR_INVENTORY',
      entityId: itemId,
      details: `Deleted vendor item "${existingItem.name}"`,
      link: `/vendors/${id}`,
      regionId,
      metadata: {
        vendorId: id,
        itemId,
        name: existingItem.name,
      },
    });

    return NextResponse.json({
      message: 'Item deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting vendor item:', error);
    return NextResponse.json(
      { error: 'Failed to delete item' },
      { status: 500 }
    );
  }
}
