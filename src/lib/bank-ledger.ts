import {
  formatPaymentMethodLabel,
  isSelectablePaymentMethod,
  type PaymentMethodValue,
} from '@/lib/payment-methods';

export type BankLedgerDirection = 'IN' | 'OUT';

export type BankLedgerSource =
  | 'B2B_SALE'
  | 'B2B_PAYMENT'
  | 'B2C_SALE'
  | 'LOOSE_GAS_SALE'
  | 'B2C_DEPOSIT'
  | 'B2C_RETURN'
  | 'VENDOR_PAYMENT'
  | 'OFFICE_EXPENSE'
  | 'VEHICLE_EXPENSE'
  | 'OFFICE_RENT'
  | 'PERSONAL_EXPENSE'
  | 'SALARY_PAYMENT'
  | 'BANK_DEPOSIT'
  | 'BANK_TRANSFER_IN'
  | 'BANK_TRANSFER_OUT'
  | 'BANK_WITHDRAWAL';

export interface BankLedgerEntry {
  id: string;
  source: BankLedgerSource;
  sourceLabel: string;
  direction: BankLedgerDirection;
  amount: number;
  /** Primary event timestamp (ISO) */
  occurredAt: string;
  dayName: string;
  dateLabel: string;
  timeLabel: string;
  /** Customer / vendor / office / vehicle / bank / employee */
  partyName: string;
  partyType: 'B2B Customer' | 'B2C Customer' | 'Walk-in Customer' | 'Vendor' | 'Office' | 'Vehicle' | 'Personal' | 'Bank' | 'Employee';
  /** Staff who recorded the entry */
  recordedBy: string | null;
  /** Region / branch where the event took place */
  regionId?: string | null;
  regionName?: string | null;
  /** What was sold / paid / expense purpose */
  details: string;
  reference: string | null;
  notes: string | null;
  typeDetail: string;
}

export const BANK_LEDGER_SOURCE_LABELS: Record<BankLedgerSource, string> = {
  B2B_SALE: 'B2B Sale Payment',
  B2B_PAYMENT: 'B2B Payment',
  B2C_SALE: 'B2C Sale',
  LOOSE_GAS_SALE: 'Loose Gas Sale',
  B2C_DEPOSIT: 'B2C Security Deposit',
  B2C_RETURN: 'B2C Return',
  VENDOR_PAYMENT: 'Vendor Payment',
  OFFICE_EXPENSE: 'Office Expense',
  VEHICLE_EXPENSE: 'Vehicle Expense',
  OFFICE_RENT: 'Office Rent',
  PERSONAL_EXPENSE: 'Personal Expense',
  SALARY_PAYMENT: 'Salary Payment',
  BANK_DEPOSIT: 'Bank Deposit',
  BANK_TRANSFER_IN: 'Bank Transfer In',
  BANK_TRANSFER_OUT: 'Bank Transfer Out',
  BANK_WITHDRAWAL: 'Withdraw',
};

export function parseBankMethodParam(
  value: string | null | undefined
): PaymentMethodValue | null {
  if (!value) return null;
  const key = value.trim().toUpperCase().replace(/\s+/g, '_');
  return isSelectablePaymentMethod(key) ? key : null;
}

export function bankMethodTitle(method: PaymentMethodValue): string {
  return formatPaymentMethodLabel(method);
}

type UserLike = {
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
} | null | undefined;

export function userDisplayName(user: UserLike): string | null {
  if (!user) return null;
  const full =
    user.name?.trim() ||
    `${user.firstName || ''} ${user.lastName || ''}`.trim() ||
    user.email?.trim() ||
    '';
  return full || null;
}

export function formatLedgerDateParts(input: Date | string) {
  const raw = typeof input === 'string' ? new Date(input) : input;
  const d = Number.isNaN(raw.getTime()) ? new Date() : raw;
  return {
    occurredAt: d.toISOString(),
    dayName: d.toLocaleDateString('en-PK', { weekday: 'long' }),
    dateLabel: d.toLocaleDateString('en-PK', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
    timeLabel: d.toLocaleTimeString('en-PK', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }),
  };
}

/** Prefer transaction `time` combined with transaction `date` when present; otherwise fall back to `date` / createdAt. */
export function coalesceEventDate(
  primary: Date | string | null | undefined,
  fallback?: Date | string | null | undefined
): Date {
  const tryParse = (value: Date | string | null | undefined): Date | null => {
    if (value == null || value === '') return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const prim = tryParse(primary);
  const fall = tryParse(fallback);

  if (prim && fall) {
    // If primary has a dummy year (< 2020) while fallback has a real transaction year (>= 2020)
    if (prim.getFullYear() < 2020 && fall.getFullYear() >= 2020) {
      const combined = new Date(fall);
      combined.setHours(
        prim.getHours(),
        prim.getMinutes(),
        prim.getSeconds(),
        prim.getMilliseconds()
      );
      return combined;
    }
    return prim;
  }

  return prim || fall || new Date();
}

export function summarizeLineItems(
  items: Array<{ name: string; quantity: number | string; totalPrice?: number | string }>
): string {
  if (!items.length) return '—';
  return items
    .map((item) => {
      const qty = Number(item.quantity);
      const qtyLabel = Number.isFinite(qty) ? qty : String(item.quantity);
      return `${item.name} × ${qtyLabel}`;
    })
    .join(', ');
}

/**
 * Compute post-transaction running balances for newest-first ledger entries
 * by walking chronologically (oldest → newest) from `openingBalance`.
 */
export function computeLedgerRunningBalances(
  entries: ReadonlyArray<Pick<BankLedgerEntry, 'direction' | 'amount'>>,
  openingBalance = 0
): number[] {
  const balances = new Array<number>(entries.length);
  let running = Number.isFinite(openingBalance) ? openingBalance : 0;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const amt = Number(entry.amount || 0);
    if (Number.isFinite(amt)) {
      running += entry.direction === 'IN' ? amt : -amt;
    }
    const rounded = Math.round(running * 100) / 100;
    balances[i] = Object.is(rounded, -0) ? 0 : rounded;
  }

  return balances;
}
