import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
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
    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'all'; // all, daily, monthly, yearly
    const date = searchParams.get('date') || new Date().toISOString();

    let startDate: Date;
    let endDate: Date = new Date(date);

    // Calculate date range based on period
    switch (period) {
      case 'daily':
        startDate = new Date(date);
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'weekly':
        startDate = new Date(date);
        startDate.setDate(startDate.getDate() - 7);
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'twoWeeks':
        startDate = new Date(date);
        startDate.setDate(startDate.getDate() - 14);
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'monthly':
        startDate = new Date(date);
        startDate.setDate(1);
        startDate.setHours(0, 0, 0, 0);
        endDate = new Date(startDate);
        endDate.setMonth(endDate.getMonth() + 1);
        endDate.setDate(0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'twoMonths':
        startDate = new Date(date);
        startDate.setMonth(startDate.getMonth() - 2);
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'sixMonths':
        startDate = new Date(date);
        startDate.setMonth(startDate.getMonth() - 6);
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 999);
        break;
      case 'yearly':
        startDate = new Date(date);
        startDate.setMonth(0, 1);
        startDate.setHours(0, 0, 0, 0);
        endDate = new Date(startDate);
        endDate.setFullYear(endDate.getFullYear() + 1);
        endDate.setDate(0);
        endDate.setHours(23, 59, 59, 999);
        break;
      default:
        // All time
        startDate = new Date('2000-01-01');
        endDate = new Date();
    }

    // Get purchases in date range (region-scoped); exclude undone/cancelled
    const purchases = await prisma.purchaseEntry.findMany({
      where: {
        vendorId: id,
        purchaseDate: {
          gte: startDate,
          lte: endDate
        },
        status: { not: 'CANCELLED' },
        ...regionScope,
      }
    });

    // Get direct vendor payments in date range (region-scoped)
    const directPayments = await prisma.vendorPayment.findMany({
      where: {
        vendorId: id,
        paymentDate: {
          gte: startDate,
          lte: endDate
        },
        status: 'COMPLETED',
        ...regionScope,
      }
    });

    // Calculate financial metrics
    const totalPurchases = purchases.reduce(
      (sum, p) => sum + Number(p.totalPrice),
      0
    );

    // For PurchaseEntry model, we need to get payments from VendorPayment model
    // that are linked to these purchase entries via invoice numbers or other means
    const purchasePayments = 0; // Will be calculated from VendorPayment records

    // Calculate direct cash payments vs balance discounts
    const periodPayments = partitionVendorPayments(directPayments);

    // Total payments = purchase payments + direct cash payments
    const totalPayments = purchasePayments + periodPayments.cashPaidTotal;

    // Calculate period outstanding balance ((period payments + discounts) - period purchases)
    const periodOutstandingBalance =
      (purchasePayments + periodPayments.settledTotal) - totalPurchases;

    // Get overall balance (all time, region-scoped)
    const allPurchases = await prisma.purchaseEntry.findMany({
      where: {
        vendorId: id,
        status: { not: 'CANCELLED' },
        ...regionScope,
      },
      select: {
        totalPrice: true
      }
    });

    // Get all direct payments (all time, region-scoped)
    const allDirectPayments = await prisma.vendorPayment.findMany({
      where: {
        vendorId: id,
        status: 'COMPLETED',
        ...regionScope,
      },
      select: { amount: true, method: true, reference: true, status: true }
    });

    // Calculate total purchases (all time)
    const allTimeTotalPurchases = allPurchases.reduce(
      (sum, p) => sum + Number(p.totalPrice),
      0
    );

    // Calculate all purchase-related payments (from VendorPayment records)
    const allPurchasePayments = 0; // Will be calculated from VendorPayment records

    // Calculate all direct cash payments + discounts
    const allTimePayments = partitionVendorPayments(allDirectPayments);

    // Overall balance = (purchase payments + direct cash payments + balance discounts) - total purchases
    const overallBalance =
      (allPurchasePayments + allTimePayments.settledTotal) - allTimeTotalPurchases;

    const report = {
      period,
      startDate,
      endDate,
      cashOut: totalPurchases, // Money going out (purchases)
      cashIn: totalPayments,   // Cash money paid out (excludes non-cash balance discounts)
      totalDiscounts: allTimePayments.discountTotal,
      periodDiscounts: periodPayments.discountTotal,
      netBalance: overallBalance,
      periodBalance: periodOutstandingBalance,
      totalPurchases,
      totalPayments,
      purchasePayments: purchasePayments,
      directPayments: periodPayments.cashPaidTotal,
      outstandingBalance: overallBalance, // Use overall balance for outstanding
      purchaseCount: purchases.length,
      directPaymentCount: directPayments.length
    };

    return NextResponse.json({ report });
  } catch (error) {
    console.error('Error generating financial report:', error);
    return NextResponse.json(
      { error: 'Failed to generate report' },
      { status: 500 }
    );
  }
}

