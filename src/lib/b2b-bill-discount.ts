/**
 * Whole-rupee discount on one B2B sale.
 * Missing or invalid values are zero so bills created before this field stay unchanged.
 */
export function billDiscountAmount(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/**
 * The discount amount the first time a transaction is seen while walking its lines.
 * Later lines of the same bill return 0 so profit and revenue drop once, not per item.
 */
export function discountOnce(
  seen: Set<string>,
  transactionId: string | null | undefined,
  discount: unknown
): number {
  if (!transactionId || seen.has(transactionId)) return 0;
  const amount = billDiscountAmount(discount);
  if (amount <= 0) return 0;
  seen.add(transactionId);
  return amount;
}

/** Debit shown for a sale: line prices minus buyback minus the bill discount. */
export function displayedSaleDebit(params: {
  saleTotal: number;
  buybackCredit: number;
  discount: unknown;
  fallbackTotal: number;
}): number {
  const discount = billDiscountAmount(params.discount);
  const net = params.saleTotal - params.buybackCredit - discount;
  if (net > 0) return net;
  if (params.saleTotal > 0) return Math.max(0, params.saleTotal - discount);
  return params.fallbackTotal;
}
