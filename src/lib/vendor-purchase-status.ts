import type { Prisma } from '@prisma/client';
import { regionScopedWhere } from '@/lib/region';

/**
 * Recomputes `PurchaseEntry.status` (`PAID` / `PARTIAL` / `PENDING`) for all
 * active (non-cancelled) purchases of a vendor from `COMPLETED` payments,
 * matching the UI's 2-pass allocation (explicit batch/invoice first, then FIFO).
 */
export async function recalculateVendorPurchaseEntryStatuses(
  tx: Prisma.TransactionClient,
  params: { vendorId: string; regionId?: string | null },
): Promise<void> {
  const { vendorId, regionId } = params;
  const regionScope = regionScopedWhere(regionId);

  const [activeEntries, completedPayments] = await Promise.all([
    tx.purchaseEntry.findMany({
      where: {
        vendorId,
        status: { not: 'CANCELLED' },
        ...regionScope,
      },
      select: {
        id: true,
        invoiceNumber: true,
        purchaseBatchId: true,
        purchaseDate: true,
        totalPrice: true,
        status: true,
      },
    }),
    tx.vendorPayment.findMany({
      where: {
        vendorId,
        status: 'COMPLETED',
        ...regionScope,
      },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        amount: true,
        purchaseBatchId: true,
        description: true,
      },
    }),
  ]);

  if (activeEntries.length === 0) return;

  type Group = {
    key: string;
    invoiceNumber: string | null;
    purchaseBatchId: string | null;
    purchaseDate: Date;
    totalPrice: number;
    totalPaid: number;
    entries: Array<{ id: string; status: string }>;
  };

  const groupsMap = new Map<string, Group>();
  for (const entry of activeEntries) {
    const key = entry.purchaseBatchId || entry.invoiceNumber || `no-invoice-${entry.id}`;
    const existing = groupsMap.get(key);
    if (!existing) {
      groupsMap.set(key, {
        key,
        invoiceNumber: entry.invoiceNumber,
        purchaseBatchId: entry.purchaseBatchId,
        purchaseDate: entry.purchaseDate,
        totalPrice: Number(entry.totalPrice || 0),
        totalPaid: 0,
        entries: [{ id: entry.id, status: entry.status }],
      });
    } else {
      existing.totalPrice += Number(entry.totalPrice || 0);
      existing.entries.push({ id: entry.id, status: entry.status });
      if (entry.purchaseDate < existing.purchaseDate) {
        existing.purchaseDate = entry.purchaseDate;
      }
      if (!existing.invoiceNumber && entry.invoiceNumber) {
        existing.invoiceNumber = entry.invoiceNumber;
      }
      if (!existing.purchaseBatchId && entry.purchaseBatchId) {
        existing.purchaseBatchId = entry.purchaseBatchId;
      }
    }
  }

  const groups = Array.from(groupsMap.values());
  const paymentPool = completedPayments.map((p) => ({
    ...p,
    remainingAmount: Number(p.amount || 0),
  }));

  // Pass 1: Explicit matching by purchaseBatchId or invoiceNumber in description
  for (const group of groups) {
    for (const p of paymentPool) {
      if (p.remainingAmount <= 0) continue;

      const isBatchMatch =
        !!group.purchaseBatchId &&
        !!p.purchaseBatchId &&
        p.purchaseBatchId === group.purchaseBatchId;

      const isInvoiceMatch =
        !!group.invoiceNumber &&
        !!p.description &&
        p.description.toLowerCase().includes(group.invoiceNumber.toLowerCase());

      if (isBatchMatch || isInvoiceMatch) {
        const needed = Math.max(0, group.totalPrice - group.totalPaid);
        if (needed > 0) {
          const take = Math.min(needed, p.remainingAmount);
          group.totalPaid += take;
          p.remainingAmount -= take;
        }
      }
    }
  }

  // Pass 2: FIFO allocation of remaining unallocated payments to oldest active purchases
  const chronologicalGroups = [...groups].sort(
    (a, b) => a.purchaseDate.getTime() - b.purchaseDate.getTime(),
  );

  for (const group of chronologicalGroups) {
    if (group.totalPrice - group.totalPaid <= 0) continue;

    for (const p of paymentPool) {
      if (p.remainingAmount <= 0) continue;
      const needed = Math.max(0, group.totalPrice - group.totalPaid);
      if (needed <= 0) break;

      const take = Math.min(needed, p.remainingAmount);
      if (take > 0) {
        group.totalPaid += take;
        p.remainingAmount -= take;
      }
    }
  }

  // Persist only changed statuses
  for (const group of groups) {
    const amountDue = Math.max(0, group.totalPrice - group.totalPaid);
    const nextStatus: 'PAID' | 'PARTIAL' | 'PENDING' =
      amountDue <= 10 ? 'PAID' : group.totalPaid > 0 ? 'PARTIAL' : 'PENDING';

    const idsToUpdate = group.entries
      .filter((e) => e.status !== nextStatus)
      .map((e) => e.id);

    if (idsToUpdate.length > 0) {
      await tx.purchaseEntry.updateMany({
        where: { id: { in: idsToUpdate } },
        data: { status: nextStatus },
      });
    }
  }
}

