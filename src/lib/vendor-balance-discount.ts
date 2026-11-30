/**
 * Supplier / Vendor balance discount on existing payables (Gas Purchase vendors).
 *
 * Stored as a completed `VendorPayment` with `method = 'BALANCE_DISCOUNT'` and
 * `reference = 'VENDOR_BALANCE_DISCOUNT'` so:
 * - Vendor net balance, Dashboard Vendor Balance, Equity Vendor Payables, and
 *   invoice FIFO statuses (`PAID` / `PARTIAL`) update automatically
 * - Cash & Bank Wallets, Daily Cash Closing, Dashboard "Vendor Payments", and
 *   "Actual Profit" exclude `BALANCE_DISCOUNT` because zero cash left wallets
 * - Original purchase entry unit costs and `basePricePer11_8kg` remain unchanged
 */

export const VENDOR_BALANCE_DISCOUNT_METHOD = 'BALANCE_DISCOUNT';
export const VENDOR_BALANCE_DISCOUNT_REF = 'VENDOR_BALANCE_DISCOUNT';
export const VENDOR_BALANCE_DISCOUNT_LABEL = 'Balance Discount';

export function isVendorBalanceDiscountPayment(
  payment:
    | {
        method?: string | null;
        reference?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!payment) return false;
  const method = (payment.method || '').trim().toUpperCase();
  if (method === VENDOR_BALANCE_DISCOUNT_METHOD) return true;
  const ref = (payment.reference || '').trim().toUpperCase();
  return ref === VENDOR_BALANCE_DISCOUNT_REF;
}

export function vendorBalanceDiscountDescription(reason?: string | null): string {
  const extra = (reason || '').trim();
  return extra ? `${VENDOR_BALANCE_DISCOUNT_LABEL}: ${extra}` : VENDOR_BALANCE_DISCOUNT_LABEL;
}

/** Whole-rupee discount amount (positive integer, 0 if invalid/non-positive). */
export function vendorDiscountRupees(amount: unknown): number {
  if (amount === null || amount === undefined || amount === '') return 0;
  const n = typeof amount === 'number' ? amount : parseFloat(String(amount));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/** Whole-rupee payable currently owed to vendor (0 if settled or vendor owes us). */
export function vendorOwedRupees(purchasesTotal: unknown, settledTotal: unknown): number {
  const purchases = Number(purchasesTotal) || 0;
  const settled = Number(settledTotal) || 0;
  const owed = purchases - settled;
  if (!Number.isFinite(owed) || owed <= 0) return 0;
  return Math.round(owed);
}

/**
 * Prisma `where` fragment that keeps only real cash/bank vendor payments and
 * excludes non-cash balance discounts.
 */
export function vendorNonDiscountPaymentWhere() {
  return {
    method: { not: VENDOR_BALANCE_DISCOUNT_METHOD },
  };
}

/** Split completed vendor payments into real cash/bank payments vs balance discounts. */
export function partitionVendorPayments<
  T extends { amount?: unknown; status?: string | null; method?: string | null; reference?: string | null },
>(payments: ReadonlyArray<T>): {
  cashPaidTotal: number;
  discountTotal: number;
  settledTotal: number;
} {
  let cashPaidTotal = 0;
  let discountTotal = 0;

  for (const payment of payments) {
    if (payment.status && payment.status !== 'COMPLETED') continue;
    const amt = Number(payment.amount || 0);
    if (!Number.isFinite(amt)) continue;
    if (isVendorBalanceDiscountPayment(payment)) {
      discountTotal += amt;
    } else {
      cashPaidTotal += amt;
    }
  }

  return {
    cashPaidTotal,
    discountTotal,
    settledTotal: cashPaidTotal + discountTotal,
  };
}

