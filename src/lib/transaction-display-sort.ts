/**
 * Newest-first (and oldest-first) ordering for ledger / transaction report lists.
 * date → time → bill number → createdAt → id
 */
export type SortableTransactionFields = {
  id?: string | null;
  date: Date | string;
  time?: Date | string | null;
  billSno?: string | number | null;
  createdAt?: Date | string | null;
};

function safeTimestamp(value?: Date | string | null): number {
  if (value === null || value === undefined || value === '') return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

function parseSortableBillNumber(value?: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function compareTransactionsNewestFirst(
  a: SortableTransactionFields,
  b: SortableTransactionFields
): number {
  const byDate = safeTimestamp(b.date) - safeTimestamp(a.date);
  if (byDate !== 0) return byDate;

  const byTime = safeTimestamp(b.time) - safeTimestamp(a.time);
  if (byTime !== 0) return byTime;

  const billA = parseSortableBillNumber(a.billSno);
  const billB = parseSortableBillNumber(b.billSno);
  if (billA !== null && billB !== null && billB !== billA) {
    return billB - billA;
  }

  const byCreatedAt = safeTimestamp(b.createdAt) - safeTimestamp(a.createdAt);
  if (byCreatedAt !== 0) return byCreatedAt;

  if (a.id && b.id && a.id !== b.id) {
    return String(b.id).localeCompare(String(a.id));
  }

  return 0;
}

export function compareTransactionsOldestFirst(
  a: SortableTransactionFields,
  b: SortableTransactionFields
): number {
  return compareTransactionsNewestFirst(b, a);
}

export function sortTransactionsNewestFirst<T extends SortableTransactionFields>(
  transactions: T[]
): T[] {
  return [...transactions].sort(compareTransactionsNewestFirst);
}

export function sortTransactionsOldestFirst<T extends SortableTransactionFields>(
  transactions: T[]
): T[] {
  return [...transactions].sort(compareTransactionsOldestFirst);
}
