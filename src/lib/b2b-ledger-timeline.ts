import {
  SortableTransactionFields,
  sortTransactionsOldestFirst,
} from '@/lib/transaction-display-sort';
import {
  isOpeningDuesSaleItem,
  isOpeningDuesTransaction,
} from '@/lib/b2b-opening-entries';

export type DecimalLike = number | string | { toString(): string };

export interface B2bTimelineTransaction extends SortableTransactionFields {
  transactionType: string;
  voided: boolean;
  totalAmount: DecimalLike;
  paidAmount?: DecimalLike | null;
  unpaidAmount?: DecimalLike | null;
  paymentStatus?: string | null;
}

export type B2bTimelineEntry<T extends B2bTimelineTransaction> = T & {
  balanceImpact: number;
  runningBalance: number;
};

export interface B2bLedgerTimelineResult<T extends B2bTimelineTransaction> {
  filterStart: Date | null;
  filterEnd: Date | null;
  hasStartDate: boolean;
  hasEndDate: boolean;
  openingBalance: number;
  periodBalanceImpact: number;
  closingBalance: number;
  allChronological: B2bTimelineEntry<T>[];
  filteredChronological: B2bTimelineEntry<T>[];
  filteredNewestFirst: B2bTimelineEntry<T>[];
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Collapse `-0` and floating-point dust (< 1e-9) to positive `0`. */
export function normalizeZero(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-9) {
    return 0;
  }
  return value;
}

function toNumeric(value: DecimalLike | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = parseFloat(value.toString());
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Parse a `startDate` filter parameter inclusively from the start of that UTC day
 * when given a `YYYY-MM-DD` date-only string, or preserve full ISO timestamps.
 */
export function parseFilterStartDate(startDate?: string | null): Date | null {
  if (!startDate) return null;
  const trimmed = startDate.trim();
  if (!trimmed) return null;
  const parsed = DATE_ONLY_PATTERN.test(trimmed)
    ? new Date(`${trimmed}T00:00:00.000Z`)
    : new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Parse an `endDate` filter parameter inclusively to the end of that UTC day
 * when given a `YYYY-MM-DD` date-only string, or preserve full ISO timestamps.
 */
export function parseFilterEndDate(endDate?: string | null): Date | null {
  if (!endDate) return null;
  const trimmed = endDate.trim();
  if (!trimmed) return null;
  const parsed = DATE_ONLY_PATTERN.test(trimmed)
    ? new Date(`${trimmed}T23:59:59.999Z`)
    : new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Net impact of a single B2B transaction on the customer's internal ledger balance
 * (positive = customer owes more; negative = customer balance reduced / credited).
 */
export function b2bTransactionBalanceImpact(transaction: B2bTimelineTransaction): number {
  if (transaction.voided) return 0;

  const totalAmount = toNumeric(transaction.totalAmount);
  let impact = 0;

  switch (transaction.transactionType) {
    case 'SALE':
      if (transaction.paidAmount !== null && transaction.paidAmount !== undefined) {
        impact = totalAmount - toNumeric(transaction.paidAmount);
      } else if (transaction.paymentStatus === 'FULLY_PAID') {
        impact = 0;
      } else if (transaction.unpaidAmount !== null && transaction.unpaidAmount !== undefined) {
        impact = toNumeric(transaction.unpaidAmount);
      } else {
        impact = totalAmount;
      }
      break;
    case 'PAYMENT':
    case 'BUYBACK':
    case 'ADJUSTMENT':
    case 'CREDIT_NOTE':
      impact = -totalAmount;
      break;
    default:
      impact = 0;
  }

  return normalizeZero(impact);
}

/**
 * Compute a single deterministic chronological ledger timeline for B2B transactions.
 * Both the Web Ledger API and the PDF Report API consume this so row order,
 * running balances, opening balance, and closing balance always agree.
 */
export function computeB2bLedgerTimeline<T extends B2bTimelineTransaction>(
  allTransactions: T[],
  options?: {
    startDate?: string | null;
    endDate?: string | null;
  }
): B2bLedgerTimelineResult<T> {
  const filterStart = parseFilterStartDate(options?.startDate);
  const filterEnd = parseFilterEndDate(options?.endDate);
  const chronological = sortTransactionsOldestFirst(allTransactions);

  let runningBalance = 0;
  let openingBalance = 0;
  let periodBalanceImpact = 0;

  const allChronological: B2bTimelineEntry<T>[] = [];
  const filteredChronological: B2bTimelineEntry<T>[] = [];

  for (const transaction of chronological) {
    const balanceImpact = b2bTransactionBalanceImpact(transaction);
    runningBalance = normalizeZero(runningBalance + balanceImpact);

    const entry: B2bTimelineEntry<T> = {
      ...transaction,
      balanceImpact,
      runningBalance,
    };
    allChronological.push(entry);

    const txTime = new Date(transaction.date).getTime();
    if (filterStart && txTime < filterStart.getTime()) {
      openingBalance = normalizeZero(openingBalance + balanceImpact);
    } else if (
      (!filterStart || txTime >= filterStart.getTime()) &&
      (!filterEnd || txTime <= filterEnd.getTime())
    ) {
      filteredChronological.push(entry);
      periodBalanceImpact = normalizeZero(periodBalanceImpact + balanceImpact);
    }
  }

  const closingBalance = normalizeZero(openingBalance + periodBalanceImpact);
  const filteredNewestFirst = [...filteredChronological].reverse();

  return {
    filterStart,
    filterEnd,
    hasStartDate: filterStart !== null,
    hasEndDate: filterEnd !== null,
    openingBalance,
    periodBalanceImpact,
    closingBalance,
    allChronological,
    filteredChronological,
    filteredNewestFirst,
  };
}

export type CylinderPeriodStat = {
  openingHeld: number;
  delivered: number;
  returned: number;
  buyback: number;
  held: number;
  buybackWeight: number;
  buybackCredit: number;
};

export type CylinderLineMovement = {
  variantKey: string;
  quantity: number;
  remainingKg?: number;
  totalPrice?: number;
};

function emptyCylinderPeriodStat(): CylinderPeriodStat {
  return {
    openingHeld: 0,
    delivered: 0,
    returned: 0,
    buyback: 0,
    held: 0,
    buybackWeight: 0,
    buybackCredit: 0,
  };
}

/**
 * Compute per-variant cylinder activity for a date range while keeping `held`
 * equal to true cumulative cylinders held as of `endDate` (or All Time).
 * Invariant: `openingHeld + delivered - returned === held`.
 */
export function computeB2bCylinderHistory<T extends { date: Date | string }>(
  allTransactions: T[],
  options: {
    startDate?: string | null;
    endDate?: string | null;
  },
  classify: (tx: T) => {
    deliveries: CylinderLineMovement[];
    buybacks: CylinderLineMovement[];
    returns: CylinderLineMovement[];
  }
): Map<string, CylinderPeriodStat> {
  const filterStart = parseFilterStartDate(options.startDate);
  const filterEnd = parseFilterEndDate(options.endDate);
  const statsMap = new Map<string, CylinderPeriodStat>();

  const getOrCreate = (variantKey: string): CylinderPeriodStat => {
    let entry = statsMap.get(variantKey);
    if (!entry) {
      entry = emptyCylinderPeriodStat();
      statsMap.set(variantKey, entry);
    }
    return entry;
  };

  for (const tx of allTransactions) {
    const txTime = new Date(tx.date).getTime();
    const isBeforeStart = filterStart !== null && txTime < filterStart.getTime();
    const isInPeriod =
      (!filterStart || txTime >= filterStart.getTime()) &&
      (!filterEnd || txTime <= filterEnd.getTime());

    if (!isBeforeStart && !isInPeriod) {
      continue;
    }

    const { deliveries, buybacks, returns } = classify(tx);

    if (isBeforeStart) {
      for (const line of deliveries) {
        if (!line.variantKey || !line.quantity) continue;
        getOrCreate(line.variantKey).openingHeld += line.quantity;
      }
      for (const line of buybacks) {
        if (!line.variantKey || !line.quantity) continue;
        getOrCreate(line.variantKey).openingHeld -= line.quantity;
      }
      for (const line of returns) {
        if (!line.variantKey || !line.quantity) continue;
        getOrCreate(line.variantKey).openingHeld -= line.quantity;
      }
      continue;
    }

    for (const line of deliveries) {
      if (!line.variantKey || !line.quantity) continue;
      getOrCreate(line.variantKey).delivered += line.quantity;
    }
    for (const line of buybacks) {
      if (!line.variantKey || !line.quantity) continue;
      const entry = getOrCreate(line.variantKey);
      entry.returned += line.quantity;
      entry.buyback += line.quantity;
      if (line.remainingKg) {
        entry.buybackWeight += line.remainingKg * line.quantity;
      }
      if (line.totalPrice) {
        entry.buybackCredit += line.totalPrice;
      }
    }
    for (const line of returns) {
      if (!line.variantKey || !line.quantity) continue;
      getOrCreate(line.variantKey).returned += line.quantity;
    }
  }

  for (const entry of statsMap.values()) {
    entry.openingHeld = normalizeZero(entry.openingHeld);
    entry.delivered = normalizeZero(entry.delivered);
    entry.returned = normalizeZero(entry.returned);
    entry.buyback = normalizeZero(entry.buyback);
    entry.buybackWeight = normalizeZero(entry.buybackWeight);
    entry.buybackCredit = normalizeZero(entry.buybackCredit);
    entry.held = normalizeZero(entry.openingHeld + entry.delivered - entry.returned);
  }

  return statsMap;
}

export type B2bReportItemLike = {
  cylinderType?: string | null;
  pricePerItem?: DecimalLike | null;
  remainingKg?: DecimalLike | null;
  buybackRate?: DecimalLike | null;
  buybackTotal?: DecimalLike | null;
  totalPrice?: DecimalLike | null;
  returnedCondition?: string | null;
};

export type B2bReportTransactionLike = {
  notes?: string | null;
  paymentReference?: string | null;
  totalAmount?: DecimalLike | null;
  transactionType?: string | null;
} | null | undefined;

/**
 * Categorize B2B transaction line items into Sale / Buyback / Empty Return.
 * Handles unified Sale+Buyback items (which store `returnedCondition: 'EMPTY'`
 * alongside `remainingKg > 0` / `buybackTotal > 0`) as well as standalone
 * buybacks (including 0% rate), opening dues, accessories, and empty returns.
 */
export function categorizeB2bReportItems<T extends B2bReportItemLike>(
  items: T[],
  transaction?: B2bReportTransactionLike
): {
  saleItems: T[];
  buybackItems: T[];
  returnItems: T[];
} {
  const saleItems: T[] = [];
  const buybackItems: T[] = [];
  const returnItems: T[] = [];

  if (isOpeningDuesTransaction(transaction)) {
    return { saleItems: [...items], buybackItems, returnItems };
  }

  for (const item of items) {
    if (isOpeningDuesSaleItem(transaction, item)) {
      saleItems.push(item);
      continue;
    }

    const hasRegularPrice = Boolean(item.pricePerItem && toNumeric(item.pricePerItem) > 0);
    const hasBuybackData = Boolean(item.remainingKg && toNumeric(item.remainingKg) > 0);
    const hasBuybackTotal = Boolean(item.buybackTotal && toNumeric(item.buybackTotal) > 0);
    const hasBuybackRateSet = item.buybackRate !== null && item.buybackRate !== undefined;
    const isExplicitEmptyReturn = item.returnedCondition === 'EMPTY';

    if (hasBuybackData || hasBuybackTotal || (hasBuybackRateSet && !isExplicitEmptyReturn)) {
      buybackItems.push(item);
    } else if (hasRegularPrice && !hasBuybackRateSet && !isExplicitEmptyReturn) {
      saleItems.push(item);
    } else if (
      item.cylinderType &&
      (isExplicitEmptyReturn || (!hasRegularPrice && !hasBuybackRateSet && !hasBuybackData))
    ) {
      returnItems.push(item);
    } else if (!item.cylinderType) {
      saleItems.push(item);
    } else if (item.cylinderType) {
      returnItems.push(item);
    }
  }

  return { saleItems, buybackItems, returnItems };
}


