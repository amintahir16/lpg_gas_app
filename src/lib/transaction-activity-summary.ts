import { buildCylinderVariantSummary, type VariantItemLike } from '@/lib/cylinder-variant-summary';
import { isBalanceDiscountTransaction } from '@/lib/b2b-balance-discount';
import { isOpeningDuesTransaction } from '@/lib/b2b-opening-entries';

type MoneyLike = number | string | { toString(): string } | null | undefined;

export interface ActivitySummaryResult {
  actionLabel: string;
  itemSummary: string;
  details: string;
}

export interface AccessoryActivityItem {
  productName?: string | null;
  itemName?: string | null;
  name?: string | null;
  category?: string | null;
  itemType?: string | null;
  quantity?: MoneyLike;
  delivered?: MoneyLike;
}

export interface B2cSecurityActivityItem extends VariantItemLike {
  isReturn?: boolean | null;
}

export interface B2bGasActivityItem {
  cylinderType?: string | null;
  cylinderVariantKey?: string | null;
  quantity?: MoneyLike;
  delivered?: MoneyLike;
  emptyReturned?: MoneyLike;
  returnedCondition?: string | null;
  remainingKg?: MoneyLike;
  buybackRate?: MoneyLike;
  buybackTotal?: MoneyLike;
  isBuyback?: boolean | null;
  productName?: string | null;
  itemName?: string | null;
  name?: string | null;
  category?: string | null;
  itemType?: string | null;
}

function toNum(value: MoneyLike): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank Transfer',
  CHECK: 'Cheque',
  CHEQUE: 'Cheque',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'EasyPaisa',
  CARD: 'Card',
};

export function formatPaymentMethodLabel(method?: string | null): string | null {
  const trimmed = method?.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (PAYMENT_METHOD_LABELS[upper]) return PAYMENT_METHOD_LABELS[upper];
  return upper
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function buildAccessorySummary(items: AccessoryActivityItem[]): string {
  const grouped = new Map<string, number>();
  for (const item of items || []) {
    const qty = toNum(item?.delivered ?? item?.quantity ?? 0);
    if (!(qty > 0)) continue;
    const label =
      item?.productName?.trim() ||
      item?.itemName?.trim() ||
      item?.name?.trim() ||
      [item?.category?.trim(), item?.itemType?.trim()].filter(Boolean).join(' - ') ||
      'Accessory';
    grouped.set(label, (grouped.get(label) || 0) + qty);
  }
  return Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, qty]) => `${qty} ${label}`)
    .join(', ');
}

export function formatB2cTransactionActivity(input: {
  customerName: string;
  billSno?: string | null;
  finalAmount?: MoneyLike;
  totalAmount?: MoneyLike;
  discountAmount?: MoneyLike;
  deliveryCharges?: MoneyLike;
  paymentMethod?: string | null;
  gasItems?: VariantItemLike[] | null;
  securityItems?: B2cSecurityActivityItem[] | null;
  accessoryItems?: AccessoryActivityItem[] | null;
  voided?: boolean;
  voidReason?: string | null;
}): ActivitySummaryResult {
  const customerName = input.customerName?.trim() || 'B2C Customer';
  const billSno = input.billSno?.trim() || null;

  const gasSold = buildCylinderVariantSummary(input.gasItems || []);
  const securityItems = input.securityItems || [];
  const securityDeposit = buildCylinderVariantSummary(
    securityItems.filter((s) => !s?.isReturn),
  );
  const securityReturn = buildCylinderVariantSummary(
    securityItems.filter((s) => !!s?.isReturn),
  );
  const accessories = buildAccessorySummary(input.accessoryItems || []);

  const actionParts: string[] = [];
  if (gasSold) actionParts.push('Gas Sale');
  if (accessories) actionParts.push('Accessories');
  if (securityDeposit) actionParts.push('Security Deposit');
  if (securityReturn) actionParts.push('Security Return');
  const actionLabel = actionParts.join(' + ');

  const itemParts: string[] = [];
  if (gasSold) itemParts.push(`Gas Sold: ${gasSold}`);
  if (securityDeposit) itemParts.push(`Security Deposit: ${securityDeposit}`);
  if (securityReturn) itemParts.push(`Security Return: ${securityReturn}`);
  if (accessories) itemParts.push(`Accessories: ${accessories}`);

  const total = Math.round(
    input.finalAmount !== undefined && input.finalAmount !== null
      ? toNum(input.finalAmount)
      : toNum(input.totalAmount),
  );
  const discount = Math.round(toNum(input.discountAmount));
  const delivery = Math.round(toNum(input.deliveryCharges));
  const methodLabel = formatPaymentMethodLabel(input.paymentMethod);
  const reason = input.voidReason?.trim() || null;

  const detailParts: string[] = input.voided
    ? [
        actionLabel ? `Voided B2C ${actionLabel}` : 'Voided B2C Transaction',
        `Customer: ${customerName}`,
        ...(billSno ? [`Bill #: ${billSno}`] : []),
        `Total: Rs ${total.toLocaleString()}`,
        ...itemParts,
        ...(reason ? [`Reason: ${reason}`] : []),
      ]
    : [
        ...(actionLabel ? [actionLabel] : []),
        `Customer: ${customerName}`,
        ...(billSno ? [`Bill #: ${billSno}`] : []),
        `Total: Rs ${total.toLocaleString()}`,
        ...(discount > 0 ? [`Discount: Rs ${discount.toLocaleString()}`] : []),
        ...(delivery > 0 ? [`Delivery: Rs ${delivery.toLocaleString()}`] : []),
        ...(methodLabel ? [`Method: ${methodLabel}`] : []),
        ...itemParts,
      ];

  return {
    actionLabel,
    itemSummary: itemParts.join(' • '),
    details: detailParts.join(' • '),
  };
}

export function formatB2bTransactionActivity(input: {
  transactionType: string;
  customerName: string;
  billSno?: string | null;
  totalAmount?: MoneyLike;
  paidAmount?: MoneyLike;
  unpaidAmount?: MoneyLike;
  discountAmount?: MoneyLike;
  buybackCredit?: MoneyLike;
  paymentMethod?: string | null;
  notes?: string | null;
  paymentReference?: string | null;
  isBalanceDiscount?: boolean;
  isOpeningDues?: boolean;
  gasItems?: B2bGasActivityItem[] | null;
  accessoryItems?: AccessoryActivityItem[] | null;
  items?: B2bGasActivityItem[] | null;
  voided?: boolean;
  voidReason?: string | null;
}): ActivitySummaryResult {
  const txType = (input.transactionType || 'SALE').toUpperCase();
  const customerName = input.customerName?.trim() || 'Customer';
  const billSno = input.billSno?.trim() || null;

  const isBalanceDiscount =
    Boolean(input.isBalanceDiscount) ||
    isBalanceDiscountTransaction({
      notes: input.notes,
      paymentReference: input.paymentReference,
      transactionType: txType,
    });
  const isOpeningDues =
    Boolean(input.isOpeningDues) ||
    isOpeningDuesTransaction({
      notes: input.notes,
      paymentReference: input.paymentReference,
      totalAmount: input.totalAmount,
    });

  const soldCylinderLines: VariantItemLike[] = [];
  const returnedEmptyLines: VariantItemLike[] = [];
  const buybackLines: VariantItemLike[] = [];
  const accessoryLines: AccessoryActivityItem[] = [...(input.accessoryItems || [])];

  const sourceLines = input.items?.length ? input.items : input.gasItems || [];
  const hasExplicitBuybackLine = sourceLines.some(
    (line) =>
      line?.isBuyback === true ||
      toNum(line?.remainingKg) > 0 ||
      (line?.buybackRate !== null && line?.buybackRate !== undefined && toNum(line?.buybackRate) > 0) ||
      toNum(line?.buybackTotal) > 0,
  );

  let derivedBuybackCredit = 0;

  for (const line of sourceLines) {
    if (!line) continue;
    if (!line.cylinderType) {
      if (!input.accessoryItems?.length) {
        accessoryLines.push(line);
      }
      continue;
    }

    const explicitBuyback =
      line.isBuyback === true ||
      toNum(line.remainingKg) > 0 ||
      (line.buybackRate !== null && line.buybackRate !== undefined && toNum(line.buybackRate) > 0) ||
      toNum(line.buybackTotal) > 0;

    if (explicitBuyback) {
      derivedBuybackCredit += toNum(line.buybackTotal);
    }

    const deliveredQty = toNum(line.delivered);
    const emptyReturnedQty = toNum(line.emptyReturned);

    if (deliveredQty > 0 || emptyReturnedQty > 0) {
      if (deliveredQty > 0) {
        soldCylinderLines.push({
          cylinderType: line.cylinderType,
          cylinderVariantKey: line.cylinderVariantKey ?? null,
          quantity: deliveredQty,
        });
      }
      if (emptyReturnedQty > 0) {
        const isBuyback =
          explicitBuyback || (txType === 'BUYBACK' && !hasExplicitBuybackLine);
        const target = isBuyback ? buybackLines : returnedEmptyLines;
        target.push({
          cylinderType: line.cylinderType,
          cylinderVariantKey: line.cylinderVariantKey ?? null,
          quantity: emptyReturnedQty,
        });
      }
      continue;
    }

    const qty = toNum(line.quantity);
    if (!(qty > 0)) continue;

    const isReturnOrBuyback =
      explicitBuyback ||
      !!line.returnedCondition ||
      txType === 'RETURN_EMPTY' ||
      txType === 'BUYBACK';

    if (isReturnOrBuyback) {
      const isBuyback =
        explicitBuyback || (txType === 'BUYBACK' && !hasExplicitBuybackLine);
      const target = isBuyback ? buybackLines : returnedEmptyLines;
      target.push({
        cylinderType: line.cylinderType,
        cylinderVariantKey: line.cylinderVariantKey ?? null,
        quantity: qty,
      });
    } else {
      soldCylinderLines.push({
        cylinderType: line.cylinderType,
        cylinderVariantKey: line.cylinderVariantKey ?? null,
        quantity: qty,
      });
    }
  }

  const soldSummary = buildCylinderVariantSummary(soldCylinderLines);
  const accessorySummary = buildAccessorySummary(accessoryLines);
  const returnedSummary = buildCylinderVariantSummary(returnedEmptyLines);
  const buybackSummary = buildCylinderVariantSummary(buybackLines);

  const hasSale =
    Boolean(soldSummary || accessorySummary) ||
    (txType === 'SALE' && !returnedSummary && !buybackSummary);
  const hasBuyback = Boolean(buybackSummary) || txType === 'BUYBACK';

  let actionLabel = '';
  if (isBalanceDiscount) {
    actionLabel = 'Balance Discount';
  } else if (isOpeningDues) {
    actionLabel = 'Opening Cylinder Dues';
  } else if (txType === 'PAYMENT') {
    actionLabel = 'Payment';
  } else if (txType === 'ADJUSTMENT') {
    actionLabel = 'Adjustment';
  } else if (txType === 'CREDIT_NOTE') {
    actionLabel = 'Credit Note';
  } else {
    const parts: string[] = [];
    if (hasSale) parts.push('Sale');
    if (returnedSummary) parts.push('Empty Return');
    if (buybackSummary) parts.push('Buyback');
    actionLabel =
      parts.join(' + ') ||
      txType
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const total = Math.round(toNum(input.totalAmount));
  const paid =
    input.paidAmount !== null && input.paidAmount !== undefined
      ? Math.round(toNum(input.paidAmount))
      : 0;
  const unpaid =
    input.unpaidAmount !== null && input.unpaidAmount !== undefined
      ? Math.round(toNum(input.unpaidAmount))
      : Math.max(0, total - paid);
  const discount = Math.round(toNum(input.discountAmount));
  const buybackCredit = Math.round(
    input.buybackCredit !== null && input.buybackCredit !== undefined
      ? toNum(input.buybackCredit)
      : derivedBuybackCredit,
  );
  const methodLabel = formatPaymentMethodLabel(input.paymentMethod);

  const moneyParts: string[] = [];
  if (txType === 'PAYMENT') {
    moneyParts.push(`Amount: Rs ${total.toLocaleString()}`);
    if (methodLabel) moneyParts.push(`Method: ${methodLabel}`);
  } else if (isBalanceDiscount) {
    moneyParts.push(`Discount: Rs ${total.toLocaleString()}`);
  } else if (!hasSale && !hasBuyback && total === 0) {
    // Pure empty return: omit Total: Rs 0 noise.
  } else if (!hasSale && hasBuyback) {
    if (total > 0) moneyParts.push(`Credit: Rs ${total.toLocaleString()}`);
  } else {
    moneyParts.push(`Total: Rs ${total.toLocaleString()}`);
    if (!isOpeningDues && (txType === 'SALE' || hasSale)) {
      if (paid > 0) {
        moneyParts.push(`Paid: Rs ${paid.toLocaleString()}`);
        if (unpaid > 0) moneyParts.push(`Unpaid: Rs ${unpaid.toLocaleString()}`);
      } else if (total > 0) {
        moneyParts.push('Unpaid');
      }
    }
    if (discount > 0) moneyParts.push(`Discount: Rs ${discount.toLocaleString()}`);
    if (buybackCredit > 0 && hasSale) {
      moneyParts.push(`Buyback Credit: Rs ${buybackCredit.toLocaleString()}`);
    }
    if (methodLabel) moneyParts.push(`Method: ${methodLabel}`);
  }

  const itemParts: string[] = [];
  if (soldSummary) itemParts.push(`Sold: ${soldSummary}`);
  if (accessorySummary) itemParts.push(`Accessories: ${accessorySummary}`);
  if (returnedSummary) itemParts.push(`Returned Empty: ${returnedSummary}`);
  if (buybackSummary) itemParts.push(`Buyback: ${buybackSummary}`);

  const reason = input.voidReason?.trim() || null;
  const detailParts: string[] = input.voided
    ? [
        `Voided B2B ${actionLabel}`,
        `Customer: ${customerName}`,
        ...(billSno ? [`Bill #: ${billSno}`] : []),
        ...moneyParts,
        ...itemParts,
        ...(reason ? [`Reason: ${reason}`] : []),
      ]
    : [
        actionLabel,
        `Customer: ${customerName}`,
        ...(billSno ? [`Bill #: ${billSno}`] : []),
        ...moneyParts,
        ...itemParts,
      ];

  return {
    actionLabel,
    itemSummary: itemParts.join(' • '),
    details: detailParts.join(' • '),
  };
}
