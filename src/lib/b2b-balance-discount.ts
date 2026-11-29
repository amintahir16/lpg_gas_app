/**
 * Goodwill / concession discount on a B2B customer's existing outstanding.
 *
 * Recorded through the standard B2B transaction pipeline as ADJUSTMENT so:
 * - Customer.ledgerBalance (net balance / AR) updates like a payment
 * - Ledger, PDF, Total In, stagnant-AR cache, and undo all reuse existing paths
 * - Original SALE line items, cash wallets, and COGS stay unchanged
 * - Net revenue falls by 100% and profit falls by 10% in the period the discount is granted
 *
 * Tagged via notes / paymentReference so display logic can label them without
 * changing ADJUSTMENT math used by any other caller.
 */

export const BALANCE_DISCOUNT_NOTE = 'Balance Discount';
export const BALANCE_DISCOUNT_REF = 'BALANCE_DISCOUNT';

export function isBalanceDiscountTransaction(
  t:
    | {
      notes?: string | null;
      paymentReference?: string | null;
      transactionType?: string | null;
    }
    | null
    | undefined,
): boolean {
  if (!t) return false;
  if ((t.paymentReference || '').trim() === BALANCE_DISCOUNT_REF) return true;
  const notes = (t.notes || '').trim();
  if (notes === BALANCE_DISCOUNT_NOTE) return true;
  if (notes.startsWith(`${BALANCE_DISCOUNT_NOTE}:`)) return true;
  return false;
}

export function balanceDiscountNotes(reason?: string | null): string {
  const extra = (reason || '').trim();
  return extra ? `${BALANCE_DISCOUNT_NOTE}: ${extra}` : BALANCE_DISCOUNT_NOTE;
}

/** Positive whole rupees the customer currently owes (0 if they are settled or in credit). */
export function outstandingOwedRupees(ledgerBalance: unknown): number {
  const n = typeof ledgerBalance === 'number' ? ledgerBalance : parseFloat(String(ledgerBalance ?? 0));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

export const BALANCE_DISCOUNT_PROFIT_RATE = 0.1;

/** Whole-rupee amount of a balance-discount row. */
export function balanceDiscountRupees(totalAmount: unknown): number {
  const n = typeof totalAmount === 'number' ? totalAmount : parseFloat(String(totalAmount ?? 0));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/** Profit deduction (10% of the discounted amount) for a balance discount. */
export function balanceDiscountProfitDeduction(amount: unknown): number {
  const rupees = balanceDiscountRupees(amount);
  if (rupees <= 0) return 0;
  return Math.round(rupees * (BALANCE_DISCOUNT_PROFIT_RATE * 100)) / 100;
}

export function sumBalanceDiscountRupees(
  rows: Array<{ totalAmount?: unknown; voided?: boolean | null }> | null | undefined,
): number {
  if (!rows?.length) return 0;
  return rows.reduce((sum, row) => {
    if (row.voided) return sum;
    return sum + balanceDiscountRupees(row.totalAmount);
  }, 0);
}

export function sumBalanceDiscountProfitDeduction(
  rows: Array<{ totalAmount?: unknown; voided?: boolean | null }> | null | undefined,
): number {
  return balanceDiscountProfitDeduction(sumBalanceDiscountRupees(rows));
}

export const BALANCE_DISCOUNT_REVENUE_LABEL = 'B2B balance discounts';

/** Prisma `where` fragment for non-voided tagged balance discounts. */
export function b2bBalanceDiscountWhere<T extends Record<string, unknown>>(extra?: T) {
  return {
    voided: false as const,
    transactionType: 'ADJUSTMENT' as const,
    paymentReference: BALANCE_DISCOUNT_REF,
    ...(extra || {}),
  };
}

/** Breakdown row so revenue drops by 100% and profit drops by 10% of the allowance. */
export function b2bBalanceDiscountLineItem(amount: number) {
  const rupees = balanceDiscountRupees(amount);
  if (rupees <= 0) return null;
  return {
    name: BALANCE_DISCOUNT_REVENUE_LABEL,
    type: 'Discount' as const,
    quantity: 0,
    revenue: -rupees,
    cost: 0,
    profit: -balanceDiscountProfitDeduction(rupees),
    rawType: BALANCE_DISCOUNT_REF,
  };
}
