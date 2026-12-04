import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere, belongsToActiveRegion } from '@/lib/region';
import { ActivityAction, logActivity } from '@/lib/activityLogger';
import { isGasPurchaseCategory } from '@/lib/vendor-categories';
import { recalculateVendorPurchaseEntryStatuses } from '@/lib/vendor-purchase-status';
import {
  VENDOR_BALANCE_DISCOUNT_METHOD,
  VENDOR_BALANCE_DISCOUNT_REF,
  isVendorBalanceDiscountPayment,
  vendorBalanceDiscountDescription,
  vendorDiscountRupees,
  vendorOwedRupees,
} from '@/lib/vendor-balance-discount';

// GET - Get all direct payments for a vendor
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
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    let dateFilter = {};
    if (startDate && endDate) {
      dateFilter = {
        paymentDate: {
          gte: new Date(startDate),
          lte: new Date(endDate)
        }
      };
    }

    const payments = await prisma.vendorPayment.findMany({
      where: {
        vendorId: id,
        ...dateFilter,
        ...regionScopedWhere(regionId),
      },
      include: {
        purchaseBatch: {
          select: {
            notes: true,
          },
        },
      },
      orderBy: [
        {
          createdAt: 'desc'
        },
        {
          paymentDate: 'desc'
        }
      ]
    });

    const normalizedPayments = payments.map(({ purchaseBatch, ...payment }) => ({
      ...payment,
      reference: payment.reference || purchaseBatch?.notes || null,
    }));

    return NextResponse.json({ payments: normalizedPayments });
  } catch (error) {
    console.error('Error fetching vendor payments:', error);
    return NextResponse.json(
      { error: 'Failed to fetch payments' },
      { status: 500 }
    );
  }
}

// POST - Create a direct payment to vendor (not tied to specific purchase)
export async function POST(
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
    const body = await request.json();
    const { amount, paymentDate, method, reference, description, invoiceNumber, reason } = body;
    const isBalanceDiscount = isVendorBalanceDiscountPayment({ method, reference });

    // Validate required fields
      if (!amount || Number(amount) <= 0) {
        return NextResponse.json(
          { error: isBalanceDiscount ? 'Please enter a discount amount of at least Rs 1.' : 'Valid payment amount is required' },
          { status: 400 }
        );
      }

      const resolvedPaymentDate = paymentDate ? new Date(paymentDate) : new Date();
      if (Number.isNaN(resolvedPaymentDate.getTime())) {
        return NextResponse.json({ error: 'Invalid payment date/time' }, { status: 400 });
      }

      // Use transaction to ensure payment and entry status updates are atomic
      const result = await prisma.$transaction(async (tx) => {
        // Verify vendor exists
        const vendor = await tx.vendor.findUnique({
        where: { id },
          include: {
            category: { select: { slug: true, name: true } },
          },
        });

          if (!vendor || !belongsToActiveRegion(vendor.regionId, regionId)) {
            throw Object.assign(new Error('Vendor not found'), { statusCode: 404 });
          }

          if (isBalanceDiscount) {
            if (!isGasPurchaseCategory(vendor.category?.slug, vendor.category?.name)) {
              throw Object.assign(
                new Error('Balance discount is only supported for gas purchase vendors.'),
                { statusCode: 400 }
              );
            }

            const [purchasesAgg, paymentsAgg] = await Promise.all([
              tx.purchaseEntry.aggregate({
                where: {
                  vendorId: id,
                  status: { not: 'CANCELLED' },
                  ...regionScope,
                },
                _sum: { totalPrice: true },
              }),
              tx.vendorPayment.aggregate({
                where: {
                  vendorId: id,
                  status: 'COMPLETED',
                  ...regionScope,
                },
                _sum: { amount: true },
              }),
            ]);

            const owed = vendorOwedRupees(
              purchasesAgg._sum.totalPrice,
              paymentsAgg._sum.amount
            );
            const discountRupees = vendorDiscountRupees(amount);

            if (owed <= 0) {
              throw Object.assign(
                new Error('Discount can only be added when you owe a balance to this vendor.'),
                { statusCode: 400 }
              );
            }
            if (discountRupees <= 0) {
              throw Object.assign(
                new Error('Please enter a discount amount of at least Rs 1.'),
                { statusCode: 400 }
              );
            }
            if (discountRupees > owed) {
              throw Object.assign(
                new Error(`Discount cannot be more than the balance owed (Rs ${owed.toLocaleString()}).`),
                { statusCode: 400 }
              );
            }

            const payment = await tx.vendorPayment.create({
              data: {
                vendorId: id,
                amount: discountRupees,
                paymentDate: resolvedPaymentDate,
                method: VENDOR_BALANCE_DISCOUNT_METHOD,
                status: 'COMPLETED',
                reference: VENDOR_BALANCE_DISCOUNT_REF,
                description: vendorBalanceDiscountDescription(
                  typeof reason === 'string' && reason.trim() ? reason : description
                ),
                createdBy: session.user.id,
                ...(vendor.regionId || regionId ? { regionId: vendor.regionId || regionId } : {}),
              },
            });

            await recalculateVendorPurchaseEntryStatuses(tx, { vendorId: id, regionId });

            return { payment, vendorName: vendor.companyName };
          }

          // Prefer batch linkage for tracked invoices; fall back to invoice text for historical entries.
          let purchaseBatchId: string | null = null;
          if (invoiceNumber) {
            const activeBatch = await tx.vendorPurchaseBatch.findFirst({
              where: {
                vendorId: id,
                invoiceNumber,
                status: 'ACTIVE',
                ...regionScopedWhere(regionId),
              },
              select: { id: true },
              orderBy: { createdAt: 'desc' },
            });
            purchaseBatchId = activeBatch?.id || null;
          }

          // Create direct payment scoped to current region.
          const payment = await tx.vendorPayment.create({
            data: {
              vendorId: id,
              amount: Number(amount),
              paymentDate: resolvedPaymentDate,
              method: method || 'CASH',
              status: 'COMPLETED',
              reference: reference || null,
              description: description || (invoiceNumber ? `Payment for invoice ${invoiceNumber}` : 'Direct payment to vendor'),
              createdBy: session.user.id,
              ...(purchaseBatchId ? { purchaseBatchId } : {}),
              ...(regionId ? { regionId } : {}),
            }
          });

          // If invoiceNumber is provided, update purchase entry statuses
          if (invoiceNumber) {
            // Find all active purchase entries with this invoice number — region-scoped.
            const purchaseEntries = await tx.purchaseEntry.findMany({
              where: {
                vendorId: id,
                invoiceNumber: invoiceNumber,
                status: { not: 'CANCELLED' },
                ...regionScopedWhere(regionId),
              }
            });

            if (purchaseEntries.length > 0) {
              // Calculate total amount for this invoice
              const invoiceTotal = purchaseEntries.reduce((sum, entry) =>
                sum + Number(entry.totalPrice), 0
              );

              // Prefer batch-linked payments; keep description fallback for historical invoices.
              const existingPayments = await tx.vendorPayment.findMany({
                where: {
                  vendorId: id,
                  status: 'COMPLETED',
                  id: {
                    not: payment.id
                  },
                  ...regionScopedWhere(regionId),
                  OR: [
                    ...(purchaseBatchId
                      ? [{ purchaseBatchId }]
                      : []),
                    {
                      description: {
                        contains: invoiceNumber
                      }
                    },
                  ],
                }
              });

              // Calculate total paid (existing + new payment)
              const totalPaid = existingPayments.reduce((sum, p) => sum + Number(p.amount), 0) + Number(amount);

              // Determine new status for all entries in this invoice
              let newStatus: 'PAID' | 'PARTIAL' | 'PENDING' = 'PENDING';
              const invoicePending = Math.max(0, invoiceTotal - totalPaid);
              if (invoicePending <= 10) {
                newStatus = 'PAID';
              } else if (totalPaid > 0) {
                newStatus = 'PARTIAL';
              }

              // Update all non-cancelled purchase entries with the new status
              await tx.purchaseEntry.updateMany({
                where: {
                  vendorId: id,
                  invoiceNumber: invoiceNumber,
                  status: { not: 'CANCELLED' },
                  ...regionScopedWhere(regionId),
                },
                data: {
                  status: newStatus as any
                }
              });

              console.log(`✅ Updated ${purchaseEntries.length} purchase entries for invoice ${invoiceNumber} to status: ${newStatus}`);
            }
          } else {
            // FIFO allocation for unassigned direct payments to settle oldest pending/partial purchase entries
            let remainingPaymentToAllocate = Number(amount);
            const activeEntries = await tx.purchaseEntry.findMany({
              where: {
                vendorId: id,
                status: { in: ['PENDING', 'PARTIAL'] },
                ...regionScopedWhere(regionId),
              },
              orderBy: { purchaseDate: 'asc' },
            });

            const groupedInvoices = new Map<string, typeof activeEntries>();
            for (const entry of activeEntries) {
              const inv = entry.invoiceNumber || `entry_${entry.id}`;
              if (!groupedInvoices.has(inv)) {
                groupedInvoices.set(inv, []);
              }
              groupedInvoices.get(inv)!.push(entry);
            }

            for (const [inv, entries] of groupedInvoices) {
              if (remainingPaymentToAllocate <= 0) break;
              const invoiceTotal = entries.reduce((s, e) => s + Number(e.totalPrice), 0);
              if (remainingPaymentToAllocate >= invoiceTotal || (invoiceTotal - remainingPaymentToAllocate <= 10)) {
                await tx.purchaseEntry.updateMany({
                  where: {
                    id: { in: entries.map(e => e.id) },
                  },
                  data: { status: 'PAID' },
                });
                remainingPaymentToAllocate = Math.max(0, remainingPaymentToAllocate - invoiceTotal);
              } else {
                await tx.purchaseEntry.updateMany({
                  where: {
                    id: { in: entries.map(e => e.id) },
                  },
                  data: { status: 'PARTIAL' },
                });
                remainingPaymentToAllocate = 0;
              }
            }
          }

          console.log('✅ Direct payment created:', {
            id: payment.id,
            vendor: vendor.companyName,
            amount: payment.amount,
            invoiceNumber: invoiceNumber || 'N/A'
          });

          return { payment };
        });

      const vendorLabel = await prisma.vendor.findUnique({
        where: { id },
        select: { companyName: true, vendorCode: true },
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.VENDOR_PAYMENT_RECORDED,
        entityType: 'VENDOR_PAYMENT',
        entityId: result.payment.id,
        details: isBalanceDiscount
          ? `Recorded balance discount of Rs ${Number(result.payment.amount).toLocaleString()} for "${vendorLabel?.companyName || 'vendor'}"`
          : `Recorded payment of Rs ${Number(result.payment.amount).toLocaleString()} to "${vendorLabel?.companyName || 'vendor'}"${invoiceNumber ? ` • Invoice: ${invoiceNumber}` : ''} • Method: ${result.payment.method}`,
        link: `/vendors/${id}`,
        regionId,
        metadata: {
          vendorId: id,
          paymentId: result.payment.id,
          amount: Number(result.payment.amount),
          method: result.payment.method,
          invoiceNumber: invoiceNumber || null,
          isBalanceDiscount,
        },
      });

      return NextResponse.json({
        payment: result.payment,
      message: isBalanceDiscount ? 'Balance discount recorded successfully' : 'Payment recorded successfully'
      }, { status: 201 });
    } catch (error) {
      console.error('Error creating vendor payment:', error);
      const statusCode =
        typeof error === 'object' &&
          error !== null &&
          'statusCode' in error &&
          typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error && statusCode !== 500 ? error.message : 'Failed to create payment';
      return NextResponse.json(
      { error: message },
        { status: statusCode }
      );
    }
  }

// PATCH - Undo a vendor balance discount (admin only; marks CANCELLED and recalculates entry statuses)
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
  ) {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      if (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN') {
        return NextResponse.json(
          { error: 'Only administrators can undo balance discounts' },
          { status: 403 }
        );
      }

      const regionId = getActiveRegionId(request);
      const { id: vendorId } = await params;
      const body = await request.json().catch(() => ({}));
      const paymentId = typeof body?.paymentId === 'string' ? body.paymentId.trim() : '';
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

      if (!paymentId) {
        return NextResponse.json({ error: 'Payment ID is required' }, { status: 400 });
      }
      if (!reason) {
        return NextResponse.json({ error: 'A reason is required to undo a balance discount' }, { status: 400 });
      }

      const vendor = await prisma.vendor.findUnique({
        where: { id: vendorId },
        select: { id: true, companyName: true, regionId: true },
      });

      if (!vendor || !belongsToActiveRegion(vendor.regionId, regionId)) {
        return NextResponse.json({ error: 'Vendor not found' }, { status: 404 });
      }

      const undone = await prisma.$transaction(async (tx) => {
        const payment = await tx.vendorPayment.findFirst({
          where: {
            id: paymentId,
            vendorId,
            ...regionScopedWhere(regionId),
          },
        });

        if (!payment) {
          throw Object.assign(new Error('Balance discount record not found'), { statusCode: 404 });
        }
        if (!isVendorBalanceDiscountPayment(payment)) {
          throw Object.assign(new Error('Only balance discounts can be undone here'), { statusCode: 400 });
        }
        if (payment.status === 'CANCELLED') {
          return { alreadyUndone: true as const, payment };
        }

        const updated = await tx.vendorPayment.update({
          where: { id: payment.id },
          data: { status: 'CANCELLED' },
        });

        await recalculateVendorPurchaseEntryStatuses(tx, { vendorId, regionId });

        return { alreadyUndone: false as const, payment: updated };
      });

      if (!undone.alreadyUndone) {
        await logActivity({
          userId: session.user.id,
          action: ActivityAction.VENDOR_PAYMENT_DELETED,
          entityType: 'VENDOR_PAYMENT',
          entityId: undone.payment.id,
          details: `Undid balance discount of Rs ${Number(undone.payment.amount).toLocaleString()} for "${vendor.companyName}" • Reason: ${reason}`,
          link: `/vendors/${vendorId}`,
          regionId,
          metadata: {
            vendorId,
            paymentId: undone.payment.id,
            amount: Number(undone.payment.amount),
            method: undone.payment.method,
            isBalanceDiscount: true,
            reason,
          },
        });
      }

      return NextResponse.json({
        payment: undone.payment,
        alreadyUndone: undone.alreadyUndone,
        message: undone.alreadyUndone ? 'Balance discount already undone' : 'Balance discount undone successfully',
      });
    } catch (error) {
      console.error('Error undoing vendor balance discount:', error);
      const statusCode =
        typeof error === 'object' &&
          error !== null &&
          'statusCode' in error &&
          typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error && statusCode !== 500 ? error.message : 'Failed to undo balance discount';
      return NextResponse.json({ error: message }, { status: statusCode });
    }
  }

  // DELETE - Delete a direct payment (admin only)
  export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
  ) {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const { id } = await params;
      const { searchParams } = new URL(request.url);
      const paymentId = searchParams.get('paymentId');

      if (!paymentId) {
        return NextResponse.json(
          { error: 'Payment ID is required' },
          { status: 400 }
        );
      }

      const regionId = getActiveRegionId(request);
      const existingPayment = await prisma.vendorPayment.findUnique({
        where: { id: paymentId },
        select: {
          id: true,
          amount: true,
          method: true,
          description: true,
          vendorId: true,
          vendor: { select: { companyName: true, vendorCode: true } },
        },
      });

      if (!existingPayment || existingPayment.vendorId !== id) {
        return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
      }

      // Delete the payment
      await prisma.vendorPayment.delete({
        where: { id: paymentId }
      });

      await logActivity({
        userId: session.user.id,
        action: ActivityAction.VENDOR_PAYMENT_DELETED,
        entityType: 'VENDOR_PAYMENT',
        entityId: paymentId,
        details: `Deleted payment of Rs ${Number(existingPayment.amount).toLocaleString()} for "${existingPayment.vendor.companyName}"`,
        link: `/vendors/${id}`,
        regionId,
        metadata: {
          vendorId: id,
          paymentId,
          amount: Number(existingPayment.amount),
          method: existingPayment.method,
        },
      });

      return NextResponse.json({
        message: 'Payment deleted successfully'
      });
    } catch (error) {
      console.error('Error deleting payment:', error);
      return NextResponse.json(
        { error: 'Failed to delete payment' },
        { status: 500 }
      );
    }
  }

