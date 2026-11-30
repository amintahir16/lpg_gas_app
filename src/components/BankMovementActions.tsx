'use client';

import { useState } from 'react';
import { useSession } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CustomSelect } from '@/components/ui/select-custom';
import {
  formatPaymentMethodLabel,
  type PaymentMethodValue,
} from '@/lib/payment-methods';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';
import {
  combineLocalDateAndTime,
  nowLocalTime,
  todayLocalDate,
} from '@/lib/financial-period';

type ModalMode = 'deposit' | 'transfer' | 'withdrawal' | null;

interface BankMovementActionsProps {
  onSaved?: () => void;
  onSuccess?: () => void;
  /**
   * When set (wallet detail page), deposit goes into this bank and
   * transfers/withdrawals always leave from this bank — From/To pickers automatically adapt.
   */
  lockedMethod?: PaymentMethodValue;
  defaultMethod?: PaymentMethodValue;
}

export function BankMovementActions({
  onSaved,
  onSuccess,
  lockedMethod,
  defaultMethod,
}: BankMovementActionsProps) {
  const { data: session } = useSession();
  const isSuperAdmin = session?.user?.role === 'SUPER_ADMIN';
  const { options, wallets } = usePaymentWallets();
  const [mode, setMode] = useState<ModalMode>(null);
  const [countInEquity, setCountInEquity] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeMethod = lockedMethod || defaultMethod;
  const isInsideWallet = Boolean(activeMethod);
  const walletLabel = activeMethod
    ? formatPaymentMethodLabel(activeMethod, wallets)
    : null;

  const defaultFrom = activeMethod || options[0]?.value || 'CASH';
  const defaultTo =
    options.find((o) => o.value !== defaultFrom)?.value ||
    options[1]?.value ||
    'BANK_TRANSFER';

  const transferToOptions = activeMethod
    ? options.filter((opt) => opt.value !== activeMethod)
    : [...options];

  const close = () => {
    setMode(null);
    setError(null);
    setSubmitting(false);
  };

  const handleSaved = () => {
    onSaved?.();
    onSuccess?.();
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!mode) return;
    const fd = new FormData(e.currentTarget);
    const amount = Number(fd.get('amount'));
    const date = String(fd.get('date') || todayLocalDate());
    const time = String(fd.get('time') || nowLocalTime());
    const notes = String(fd.get('notes') || '').trim();
    const movementDate = combineLocalDateAndTime(date, time).toISOString();

    const payload =
      mode === 'deposit'
        ? {
            type: 'DEPOSIT',
            toMethod: activeMethod || String(fd.get('toMethod')),
            amount,
            date: movementDate,
            notes: notes || null,
            countInEquity: isSuperAdmin ? countInEquity : false,
          }
        : mode === 'transfer'
          ? {
              type: 'TRANSFER',
              fromMethod: activeMethod || String(fd.get('fromMethod')),
              toMethod: String(fd.get('toMethod')),
              amount,
              date: movementDate,
              notes: notes || null,
            }
          : {
              type: 'WITHDRAWAL',
              fromMethod: activeMethod || String(fd.get('fromMethod')),
              amount,
              date: movementDate,
              notes: notes || null,
              countInEquity: isSuperAdmin ? countInEquity : false,
            };

    try {
      setSubmitting(true);
      setError(null);
      const res = await fetch('/api/financial/banks/movements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save');
      }
      close();
      handleSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSubmitting(false);
    }
  };

  const depositTitle =
    isInsideWallet && walletLabel
      ? `Add Amount to ${walletLabel}`
      : 'Add Amount to Bank / Wallet';
  const transferTitle =
    isInsideWallet && walletLabel
      ? `Move Amount from ${walletLabel}`
      : 'Move Amount Between Banks / Wallets';
  const withdrawalTitle =
    isInsideWallet && walletLabel
      ? `Withdraw from ${walletLabel}`
      : 'Withdraw from Bank / Wallet';

  const modalSubtitle =
    mode === 'deposit'
      ? isInsideWallet && walletLabel
        ? `Record an external deposit directly into ${walletLabel}`
        : 'Record an external deposit directly into a selected bank/wallet'
      : mode === 'transfer'
        ? isInsideWallet && walletLabel
          ? `Transfer funds out of ${walletLabel} into another bank/wallet`
          : 'Move funds internally from one bank/wallet into another'
        : isInsideWallet && walletLabel
          ? `Record cash/funds leaving ${walletLabel}`
          : 'Record cash/funds leaving a bank/wallet';

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setError(null);
            setCountInEquity(true);
            setMode('deposit');
          }}
          className="h-8 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
        >
          + Add Amount
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setError(null);
            setMode('transfer');
          }}
          className="h-8 text-xs font-semibold border-indigo-200 text-indigo-700 hover:bg-indigo-50"
        >
          Move Amount
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setError(null);
            setCountInEquity(true);
            setMode('withdrawal');
          }}
          className="h-8 text-xs font-semibold border-rose-200 text-rose-700 hover:bg-rose-50"
        >
          Withdraw
        </Button>
      </div>

      {mode && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-5 w-full max-w-md shadow-2xl border border-gray-100 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  {mode === 'deposit'
                    ? depositTitle
                    : mode === 'transfer'
                      ? transferTitle
                      : withdrawalTitle}
                </h2>
                <p className="text-[10px] text-gray-500 font-medium">{modalSubtitle}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={close}
                className="h-8 w-8 p-0 rounded-full"
                type="button"
              >
                <span className="text-xl">×</span>
              </Button>
            </div>

            {error && (
              <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <form onSubmit={submit} className="space-y-3">
              {/* Deposit Mode */}
              {mode === 'deposit' && (
                isInsideWallet && walletLabel ? (
                  <div className="rounded-lg bg-emerald-50/80 border border-emerald-200 p-2.5 flex items-center justify-between">
                    <span className="text-xs text-emerald-800 font-medium">Adding funds directly to:</span>
                    <span className="text-xs font-bold text-emerald-900 bg-white px-2.5 py-1 rounded shadow-xs border border-emerald-200">
                      {walletLabel}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                      Bank / Destination Wallet
                    </label>
                    <CustomSelect
                      name="toMethod"
                      defaultValue={defaultFrom}
                      options={[...options]}
                      required
                    />
                  </div>
                )
              )}

              {/* Transfer Mode */}
              {mode === 'transfer' && (
                isInsideWallet && walletLabel ? (
                  <div className="space-y-2.5">
                    <div className="rounded-lg bg-indigo-50/80 border border-indigo-200 p-2.5 flex items-center justify-between">
                      <span className="text-xs text-indigo-800 font-medium">Transferring from:</span>
                      <span className="text-xs font-bold text-indigo-900 bg-white px-2.5 py-1 rounded shadow-xs border border-indigo-200">
                        {walletLabel}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                        Transfer To (Destination Wallet)
                      </label>
                      <CustomSelect
                        name="toMethod"
                        defaultValue={transferToOptions[0]?.value}
                        options={[...transferToOptions]}
                        required
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                        From
                      </label>
                      <CustomSelect
                        name="fromMethod"
                        defaultValue={defaultFrom}
                        options={[...options]}
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                        To
                      </label>
                      <CustomSelect
                        name="toMethod"
                        defaultValue={defaultTo}
                        options={[...options]}
                        required
                      />
                    </div>
                  </div>
                )
              )}

              {/* Withdrawal Mode */}
              {mode === 'withdrawal' && (
                isInsideWallet && walletLabel ? (
                  <div className="space-y-2">
                    <div className="rounded-lg bg-rose-50/80 border border-rose-200 p-2.5 flex items-center justify-between">
                      <span className="text-xs text-rose-800 font-medium">Withdrawing funds from:</span>
                      <span className="text-xs font-bold text-rose-900 bg-white px-2.5 py-1 rounded shadow-xs border border-rose-200">
                        {walletLabel}
                      </span>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-800">
                      This amount is withdrawn from <span className="font-semibold">{walletLabel}</span> and is not moved to another bank.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                        From Wallet
                      </label>
                      <CustomSelect
                        name="fromMethod"
                        defaultValue={defaultFrom}
                        options={[...options]}
                        required
                      />
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-800">
                      This amount is withdrawn from the selected wallet and is not moved to another bank.
                    </div>
                  </div>
                )
              )}

              <div className="space-y-1">
                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                  Amount (PKR) <span className="text-red-500">*</span>
                </label>
                <Input
                  name="amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="0.00"
                  required
                  autoFocus
                  className="font-bold text-base h-9"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                    Date
                  </label>
                  <Input
                    name="date"
                    type="date"
                    defaultValue={todayLocalDate()}
                    required
                    className="h-8 text-xs font-semibold"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                    Time
                  </label>
                  <Input
                    name="time"
                    type="time"
                    defaultValue={nowLocalTime()}
                    required
                    className="h-8 text-xs font-semibold"
                  />
                </div>
              </div>

              {isSuperAdmin && (mode === 'deposit' || mode === 'withdrawal') && (
                <label
                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                    countInEquity
                      ? mode === 'deposit'
                        ? 'border-emerald-200 bg-emerald-50/70'
                        : 'border-rose-200 bg-rose-50/70'
                      : 'border-gray-200 bg-gray-50/60'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={countInEquity}
                    onChange={(e) => setCountInEquity(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300 text-slate-900 focus:ring-slate-900"
                  />
                  <div className="leading-snug">
                    <div className="text-xs font-semibold text-gray-900">
                      {mode === 'deposit'
                        ? 'Count as Owner Capital Put In'
                        : 'Count as Owner Drawing (Withdrawal)'}
                    </div>
                    <div className="text-[11px] text-gray-600">
                      {mode === 'deposit'
                        ? 'Updates wallet balance AND adds to Owner Capital Put In in Business Equity.'
                        : 'Updates wallet balance AND records under Owner Drawings in Business Equity.'}
                    </div>
                  </div>
                </label>
              )}

              <div className="space-y-1">
                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">
                  Notes / Description
                </label>
                <Input
                  name="notes"
                  placeholder="Optional reference / purpose..."
                  className="h-8 text-xs font-medium"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={close}
                  disabled={submitting}
                  className="h-8 text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className={`h-8 px-4 text-xs font-bold text-white shadow-sm ${
                    mode === 'deposit'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : mode === 'transfer'
                        ? 'bg-indigo-600 hover:bg-indigo-700'
                        : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {mode === 'deposit'
                    ? submitting
                      ? 'Adding Amount...'
                      : 'Add Amount'
                    : mode === 'transfer'
                      ? submitting
                        ? 'Moving Amount...'
                        : 'Move Amount'
                      : submitting
                        ? 'Withdrawing...'
                        : 'Withdraw Amount'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
