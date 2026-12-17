'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  BanknotesIcon,
  BuildingLibraryIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  PlusIcon,
  ScaleIcon,
  TrashIcon,
  ArrowUpRightIcon,
} from '@heroicons/react/24/outline';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { CustomSelect } from '@/components/ui/select-custom';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { todayLocalDate } from '@/lib/financial-period';
import type { BankWalletOption } from '@/lib/payment-methods';
import type {
  CapitalEntryType,
  EquityCalculationResult,
} from '@/lib/equity-calc';
import type { EquityCapitalLedgerRow } from '@/lib/equity-server';

interface EquityApiResponse {
  regionId: string | null;
  regionName: string;
  calculatedAt: string;
  latestPlantPrice118kg: number | null;
  latestGasPurchaseBase118kg?: number | null;
  gasCostSource?: 'LAST_GAS_PURCHASE' | 'PLANT_PRICE_FALLBACK';
  calculation: EquityCalculationResult;
  wallets: BankWalletOption[];
  capitalEntries: EquityCapitalLedgerRow[];
}

const ENTRY_TYPE_OPTIONS: Array<{
  type: CapitalEntryType;
  label: string;
  shortDesc: string;
  affectsWallet: boolean;
  tone: string;
}> = [
  {
    type: 'CAPITAL_INJECTION',
    label: 'Put Cash Into Wallet',
    shortDesc: 'Owner adds fresh money into Cash or a Bank Wallet',
    affectsWallet: true,
    tone: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  },
  {
    type: 'OWNER_DRAWING',
    label: 'Owner Withdraws Cash',
    shortDesc: 'Owner takes money out of a Wallet for personal use',
    affectsWallet: true,
    tone: 'border-rose-300 bg-rose-50 text-rose-900',
  },
  {
    type: 'OPENING_CAPITAL',
    label: 'Opening / Existing Capital',
    shortDesc: 'Capital already inside cylinders, stock, or starting cash',
    affectsWallet: false,
    tone: 'border-indigo-300 bg-indigo-50 text-indigo-900',
  },
  {
    type: 'HISTORICAL_DRAWING',
    label: 'Historical Owner Drawing',
    shortDesc: 'Past profit/capital taken out before starting this tracker',
    affectsWallet: false,
    tone: 'border-amber-300 bg-amber-50 text-amber-900',
  },
];

function entryBadgeProps(entryType: CapitalEntryType): {
  label: string;
  className: string;
} {
  switch (entryType) {
    case 'CAPITAL_INJECTION':
      return {
        label: 'Wallet Capital In',
        className: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      };
    case 'OPENING_CAPITAL':
      return {
        label: 'Opening Capital',
        className: 'bg-indigo-100 text-indigo-800 border-indigo-200',
      };
    case 'OWNER_DRAWING':
      return {
        label: 'Owner Withdrawal',
        className: 'bg-rose-100 text-rose-800 border-rose-200',
      };
    case 'HISTORICAL_DRAWING':
      return {
        label: 'Historical Drawing',
        className: 'bg-amber-100 text-amber-800 border-amber-200',
      };
  }
}

export default function BusinessEquityPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [data, setData] = useState<EquityApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modal state for recording Owner Capital / Drawings
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [entryType, setEntryType] = useState<CapitalEntryType>('CAPITAL_INJECTION');
  const [amount, setAmount] = useState('');
  const [walletCode, setWalletCode] = useState('CASH');
  const [date, setDate] = useState(todayLocalDate);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'authenticated' && session?.user?.role !== 'SUPER_ADMIN') {
      router.replace('/financial');
    }
  }, [status, session, router]);

  const fetchEquity = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch('/api/financial/equity');
      if (res.status === 403 || res.status === 401) {
        router.replace('/financial');
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to load business equity');
      }
      const json: EquityApiResponse = await res.json();
      setData(json);
      if (json.wallets?.length) {
        setWalletCode((prev) =>
          json.wallets.some((w) => w.code === prev) ? prev : json.wallets[0].code
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load equity data');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (status === 'authenticated' && session?.user?.role === 'SUPER_ADMIN') {
      fetchEquity();
    }
  }, [status, session, fetchEquity]);

  const formatCurrency = (val: number) =>
    new Intl.NumberFormat('en-PK', {
      style: 'currency',
      currency: 'PKR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Math.round(val));

  const formatDate = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-PK', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const openModal = (initialType: CapitalEntryType = 'CAPITAL_INJECTION') => {
    setEntryType(initialType);
    setAmount('');
    setDate(todayLocalDate());
    setNotes('');
    setModalError(null);
    if (data?.wallets?.length) {
      setWalletCode(data.wallets[0].code);
    }
    setIsModalOpen(true);
  };

  const handleCreateEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount < 1) {
      setModalError('Enter a valid amount of at least PKR 1.');
      return;
    }
    const needsWallet =
      entryType === 'CAPITAL_INJECTION' || entryType === 'OWNER_DRAWING';
    if (needsWallet && !walletCode) {
      setModalError('Please choose a wallet or bank account.');
      return;
    }

    try {
      setSubmitting(true);
      setModalError(null);
      const res = await fetch('/api/financial/equity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entryType,
          amount: Math.round(numericAmount),
          walletCode: needsWallet ? walletCode : undefined,
          date,
          notes: notes.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed to save entry');
      }
      if (body.snapshot) {
        setData(body.snapshot);
      } else {
        await fetchEquity();
      }
      setIsModalOpen(false);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save entry');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteEntry = async (row: EquityCapitalLedgerRow) => {
    const confirmed = window.confirm(
      `Remove this ${entryBadgeProps(row.entryType).label} entry of ${formatCurrency(row.amount)}?` +
        (row.source === 'BANK_MOVEMENT'
          ? '\n\nThis will also reverse the cash movement in that wallet.'
          : '')
    );
    if (!confirmed) return;

    try {
      setDeletingId(row.id);
      const params = new URLSearchParams({
        id: row.id,
        source: row.source,
      });
      if (row.settingsKey) {
        params.set('settingsKey', row.settingsKey);
      }
      const res = await fetch(`/api/financial/equity?${params.toString()}`, {
        method: 'DELETE',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed to remove entry');
      }
      if (body.snapshot) {
        setData(body.snapshot);
      } else {
        await fetchEquity();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove entry');
    } finally {
      setDeletingId(null);
    }
  };

  const calc = data?.calculation;
  const meta = calc?.inventoryMeta;
  const cap = calc?.capitalTracker;
  const selectedTypeConfig =
    ENTRY_TYPE_OPTIONS.find((o) => o.type === entryType) ?? ENTRY_TYPE_OPTIONS[0];
  const walletOptions = (data?.wallets ?? []).map((w) => ({
    value: w.code,
    label: w.name,
  }));

  const capitalPutInBreakdown = cap
    ? [
        cap.openingCapital > 0 ? `Opening ${formatCurrency(cap.openingCapital)}` : null,
        cap.walletCapitalInjections > 0
          ? `Wallet ${formatCurrency(cap.walletCapitalInjections)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'No capital recorded'
    : '';

  const drawingsBreakdown = cap
    ? [
        cap.personalExpenses > 0 ? `Personal ${formatCurrency(cap.personalExpenses)}` : null,
        cap.taggedOwnerWithdrawals > 0
          ? `Cash ${formatCurrency(cap.taggedOwnerWithdrawals)}`
          : null,
        cap.historicalDrawings > 0
          ? `Historical ${formatCurrency(cap.historicalDrawings)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'No drawings recorded'
    : '';

  const needsOpeningCapitalHint = Boolean(
    calc && cap && cap.openingCapital === 0 && calc.totalEquity > 0
  );
  const isBalanced = Boolean(
    calc && cap && cap.netOwnerCapital + cap.retainedProfit === calc.totalEquity
  );

  if (status === 'loading' || (status === 'authenticated' && session?.user?.role !== 'SUPER_ADMIN')) {
    return null;
  }

  return (
    <div className="space-y-6 max-w-[1200px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push('/financial')}
            className="flex items-center justify-center h-9 w-9 p-0 shrink-0"
            aria-label="Back to Financial"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-gray-900 flex items-center">
                <ScaleIcon className="w-7 h-7 mr-2 text-slate-800" />
                Business Equity &amp; Owner Capital
              </h1>
              <Badge variant="outline" className="bg-slate-100 text-slate-700 border-slate-300 font-medium">
                {data?.regionName || 'Loading...'} • All-Time Live
              </Badge>
            </div>
            <p className="text-sm text-gray-500 mt-0.5">
              Live net worth and owner capital overview
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchEquity}
            disabled={loading}
            className="h-9"
          >
            <ArrowPathIcon className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => openModal('CAPITAL_INJECTION')}
            className="h-9 bg-slate-900 hover:bg-slate-800 text-white"
          >
            <PlusIcon className="w-4 h-4 mr-1.5" />
            Record Capital / Drawing
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {meta && meta.unpricedFullCylinderCount > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3 text-sm text-amber-900">
          <ExclamationTriangleIcon className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">
              {meta.unpricedFullCylinderCount} full cylinder{meta.unpricedFullCylinderCount === 1 ? '' : 's'} excluded from gas valuation:
            </span>{' '}
            latest plant price or cylinder capacity was not set for {meta.unpricedFullCylinderCount === 1 ? 'that cylinder' : 'those cylinders'}. Set today&apos;s plant price in Settings / Admin to value their gas.
          </div>
        </div>
      )}

      {/* Top 3 Balance Sheet Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* Total Equity */}
        <div className="relative overflow-hidden rounded-2xl p-5 bg-gradient-to-br from-slate-800 to-slate-950 text-white shadow-sm">
          <div className="absolute -right-6 -bottom-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Business Equity
              </span>
              <div className="p-2 rounded-xl bg-white/15">
                <ScaleIcon className="w-5 h-5 text-white" />
              </div>
            </div>
            <div className="text-3xl font-extrabold tracking-tight tabular-nums mb-1">
              {loading && !calc ? (
                <div className="h-9 w-44 bg-white/20 rounded-lg animate-pulse" />
              ) : (
                formatCurrency(calc?.totalEquity ?? 0)
              )}
            </div>
            <p className="text-xs text-slate-300">Assets minus liabilities</p>
          </div>
        </div>

        {/* Total Assets */}
        <div className="relative overflow-hidden rounded-2xl p-5 bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-sm">
          <div className="absolute -right-6 -bottom-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                Total Assets
              </span>
              <div className="p-2 rounded-xl bg-white/20">
                <BanknotesIcon className="w-5 h-5 text-white" />
              </div>
            </div>
            <div className="text-3xl font-extrabold tracking-tight tabular-nums mb-1">
              {loading && !calc ? (
                <div className="h-9 w-44 bg-white/20 rounded-lg animate-pulse" />
              ) : (
                formatCurrency(calc?.totalAssets ?? 0)
              )}
            </div>
            <p className="text-xs text-emerald-100">What the business owns</p>
          </div>
        </div>

        {/* Total Liabilities */}
        <div className="relative overflow-hidden rounded-2xl p-5 bg-gradient-to-br from-rose-500 to-red-600 text-white shadow-sm">
          <div className="absolute -right-6 -bottom-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-rose-100">
                Total Liabilities
              </span>
              <div className="p-2 rounded-xl bg-white/20">
                <BuildingLibraryIcon className="w-5 h-5 text-white" />
              </div>
            </div>
            <div className="text-3xl font-extrabold tracking-tight tabular-nums mb-1">
              {loading && !calc ? (
                <div className="h-9 w-44 bg-white/20 rounded-lg animate-pulse" />
              ) : (
                formatCurrency(calc?.totalLiabilities ?? 0)
              )}
            </div>
            <p className="text-xs text-rose-100">What the business owes</p>
          </div>
        </div>
      </div>

      {/* Owner Capital & Growth Summary */}
      <Card className="border border-gray-200/80 shadow-sm">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4">
          <div>
            <CardTitle className="text-base font-bold text-gray-900">
              Owner Capital &amp; Growth
            </CardTitle>
            <CardDescription className="text-xs text-gray-500 mt-0.5">
              How much equity came from owner investment vs. business growth
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openModal('OPENING_CAPITAL')}
              className="h-8 px-3 text-xs font-medium"
            >
              + Opening Capital
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openModal('OWNER_DRAWING')}
              className="h-8 px-3 text-xs font-medium text-rose-700 border-rose-200 hover:bg-rose-50"
            >
              − Drawing
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x divide-gray-200/80 rounded-xl border border-gray-200/80 bg-gray-50/50 overflow-hidden">
            {/* 1. Capital Put In */}
            <div className="p-4">
              <div className="flex items-center gap-1.5 text-xs font-medium text-gray-500">
                <span>Capital Put In</span>
                <span
                  title="Opening Capital + Cash deposits put into business wallets"
                  className="text-gray-400 hover:text-gray-600 cursor-help"
                >
                  <InformationCircleIcon className="w-3.5 h-3.5" />
                </span>
              </div>
              {loading && !cap ? (
                <div className="h-7 w-28 bg-gray-200/80 rounded-md animate-pulse mt-1.5" />
              ) : (
                <p className="text-2xl font-bold tracking-tight tabular-nums text-gray-900 mt-1">
                  {formatCurrency(cap?.capitalPutIn ?? 0)}
                </p>
              )}
              <p className="mt-1.5 text-xs text-gray-500 truncate" title={capitalPutInBreakdown}>
                {capitalPutInBreakdown || '—'}
              </p>
            </div>

            {/* 2. Owner Drawings */}
            <div className="p-4">
              <div className="flex items-center gap-1.5 text-xs font-medium text-gray-500">
                <span>Owner Drawings</span>
                <span
                  title="Personal expenses + owner wallet withdrawals + historical drawings (already deducted in wallet balances — not deducted twice)"
                  className="text-gray-400 hover:text-gray-600 cursor-help"
                >
                  <InformationCircleIcon className="w-3.5 h-3.5" />
                </span>
              </div>
              {loading && !cap ? (
                <div className="h-7 w-28 bg-gray-200/80 rounded-md animate-pulse mt-1.5" />
              ) : (
                <p className="text-2xl font-bold tracking-tight tabular-nums text-rose-600 mt-1">
                  {(cap?.ownerDrawings ?? 0) > 0 ? '− ' : ''}
                  {formatCurrency(cap?.ownerDrawings ?? 0)}
                </p>
              )}
              <p className="mt-1.5 text-xs text-gray-500 truncate" title={drawingsBreakdown}>
                {drawingsBreakdown || '—'}
              </p>
            </div>

            {/* 3. Net Invested */}
            <div className="p-4">
              <div className="flex items-center gap-1.5 text-xs font-medium text-gray-500">
                <span>Net Invested</span>
                <span
                  title="Capital Put In minus Owner Drawings"
                  className="text-gray-400 hover:text-gray-600 cursor-help"
                >
                  <InformationCircleIcon className="w-3.5 h-3.5" />
                </span>
              </div>
              {loading && !cap ? (
                <div className="h-7 w-28 bg-gray-200/80 rounded-md animate-pulse mt-1.5" />
              ) : (
                <p
                  className={`text-2xl font-bold tracking-tight tabular-nums mt-1 ${
                    (cap?.netOwnerCapital ?? 0) < 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {formatCurrency(cap?.netOwnerCapital ?? 0)}
                </p>
              )}
              <p className="mt-1.5 text-xs text-gray-500">
                {(cap?.netOwnerCapital ?? 0) < 0
                  ? 'Drawn above recorded capital'
                  : 'Owner money in business'}
              </p>
            </div>

            {/* 4. Business Growth */}
            <div className="p-4 bg-white/80">
              <div className="flex items-center gap-1.5 text-xs font-medium text-gray-500">
                <span>Business Growth</span>
                <span
                  title="Business Equity minus Net Invested — total wealth earned by the business above your recorded investment"
                  className="text-gray-400 hover:text-gray-600 cursor-help"
                >
                  <InformationCircleIcon className="w-3.5 h-3.5" />
                </span>
              </div>
              {loading && !cap ? (
                <div className="h-7 w-32 bg-gray-200/80 rounded-md animate-pulse mt-1.5" />
              ) : (
                <p
                  className={`text-2xl font-bold tracking-tight tabular-nums mt-1 ${
                    (cap?.retainedProfit ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  {(cap?.retainedProfit ?? 0) >= 0 ? '+' : '−'}{' '}
                  {formatCurrency(Math.abs(cap?.retainedProfit ?? 0))}
                </p>
              )}
              <p className="mt-1.5 text-xs text-gray-500">Value earned above capital</p>
            </div>
          </div>

          {needsOpeningCapitalHint && (
            <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <span>
                Starting cylinders &amp; stock aren&apos;t logged as Opening Capital yet, so Business Growth reflects total equity.
              </span>
              <button
                type="button"
                onClick={() => openModal('OPENING_CAPITAL')}
                className="font-semibold text-amber-800 hover:text-amber-950 underline underline-offset-2 whitespace-nowrap"
              >
                Add Opening Capital →
              </button>
            </div>
          )}

          {calc && cap && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-0.5 text-xs text-gray-500 tabular-nums">
              <span>
                Net Invested ({formatCurrency(cap.netOwnerCapital)}) + Business Growth ({formatCurrency(cap.retainedProfit)}) = Business Equity ({formatCurrency(calc.totalEquity)})
              </span>
              {isBalanced && (
                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                  <CheckCircleIcon className="w-3.5 h-3.5" />
                  Balanced
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Assets & Liabilities Breakdown Side-by-Side / Stacked */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Assets */}
        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle className="text-emerald-800">Assets Breakdown (What the Business Owns)</CardTitle>
            <CardDescription>
              All cash balances, physical inventory values, and recoverable dues
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset Item</TableHead>
                  <TableHead>Valuation Basis</TableHead>
                  <TableHead className="text-right">Value (PKR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() => router.push('/financial/wallets')}
                      className="inline-flex items-center gap-1 hover:underline text-gray-900"
                    >
                      Cash &amp; Bank Wallets
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                  </TableCell>
                  <TableCell className="text-xs text-gray-600">
                    All-time closing net across {meta?.walletBreakdown.length ?? 0} active wallets
                  </TableCell>
                  <TableCell className="text-right font-semibold">
                    {formatCurrency(calc?.assets.cashAndWallets ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() => router.push('/inventory/cylinders')}
                      className="inline-flex items-center gap-1 hover:underline text-gray-900"
                    >
                      Cylinder Fleet (Shells)
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                  </TableCell>
                  <TableCell className="text-xs text-gray-600">
                    {meta?.totalCylinderCount ?? 0} cylinders ({meta?.fullCylinderCount ?? 0} Full, {meta?.emptyCylinderCount ?? 0} Empty, {meta?.withCustomerCylinderCount ?? 0} With Customer) @ purchase price
                  </TableCell>
                  <TableCell className="text-right font-semibold">
                    {formatCurrency(calc?.assets.cylinderShells ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell className="font-medium">Gas Inside FULL Cylinders</TableCell>
                  <TableCell className="text-xs text-gray-600">
                    {meta?.pricedFullCylinderCount ?? 0} full cylinders valued @{' '}
                    {data?.gasCostSource === 'LAST_GAS_PURCHASE'
                      ? 'last gas purchase base'
                      : 'latest plant price'}
                    {(() => {
                      const rate =
                        data?.gasCostSource === 'LAST_GAS_PURCHASE'
                          ? data?.latestGasPurchaseBase118kg
                          : data?.latestPlantPrice118kg;
                      return rate ? ` (${formatCurrency(rate)} / 11.8kg)` : '';
                    })()}
                  </TableCell>
                  <TableCell className="text-right font-semibold text-emerald-700">
                    {formatCurrency(calc?.assets.gasInFullCylinders ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() => router.push('/inventory/accessories')}
                      className="inline-flex items-center gap-1 hover:underline text-gray-900"
                    >
                      Accessories &amp; Other Stock
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                  </TableCell>
                  <TableCell className="text-xs text-gray-600">
                    {meta?.customItemCount ?? 0} active stock items @ cost value
                  </TableCell>
                  <TableCell className="text-right font-semibold">
                    {formatCurrency(calc?.assets.accessoriesAndOtherStock ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() => router.push('/customers/b2b')}
                      className="inline-flex items-center gap-1 hover:underline text-gray-900"
                    >
                      B2B Customer Receivables
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                  </TableCell>
                  <TableCell className="text-xs text-gray-600">
                    {meta?.positiveB2bCustomerCount ?? 0} customers with unpaid balance
                  </TableCell>
                  <TableCell className="text-right font-semibold">
                    {formatCurrency(calc?.assets.b2bReceivables ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      onClick={() => router.push('/vendors')}
                      className="inline-flex items-center gap-1 hover:underline text-gray-900"
                    >
                      Vendor Advance Credits
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                  </TableCell>
                  <TableCell className="text-xs text-gray-600">
                    {meta?.advanceVendorCount ?? 0} vendors where paid &gt; purchases
                  </TableCell>
                  <TableCell className="text-right font-semibold">
                    {formatCurrency(calc?.assets.vendorAdvances ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow className="bg-emerald-50/70 font-bold">
                  <TableCell colSpan={2} className="text-emerald-950">
                    Total Business Assets
                  </TableCell>
                  <TableCell className="text-right text-emerald-800">
                    {formatCurrency(calc?.totalAssets ?? 0)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>

            {/* Per-wallet breakdown pills */}
            {meta && meta.walletBreakdown.length > 0 && (
              <div className="pt-2 border-t border-gray-100">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                  Wallet Balances Included in Cash &amp; Bank Wallets
                </p>
                <div className="flex flex-wrap gap-2">
                  {meta.walletBreakdown.map((w) => (
                    <button
                      key={w.code}
                      type="button"
                      onClick={() => router.push(`/financial/banks/${w.code}?period=all`)}
                      className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs hover:bg-gray-100 transition-colors"
                    >
                      <span className="font-medium text-gray-700">{w.name}:</span>
                      <span
                        className={`font-bold ${
                          w.balance < 0 ? 'text-rose-700' : 'text-gray-900'
                        }`}
                      >
                        {formatCurrency(w.balance)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Liabilities */}
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-rose-800">Liabilities Breakdown (What the Business Owes)</CardTitle>
            <CardDescription>
              Unpaid vendor dues, refundable B2C deposits, and customer advance credits
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Liability Item</TableHead>
                  <TableHead className="text-right">Amount (PKR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => router.push('/vendors')}
                      className="inline-flex items-center gap-1 font-medium hover:underline text-gray-900"
                    >
                      Vendor Payables
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                    <p className="text-xs text-gray-500">
                      {meta?.payableVendorCount ?? 0} vendors with unpaid purchases
                    </p>
                  </TableCell>
                  <TableCell className="text-right font-semibold text-rose-700">
                    {formatCurrency(calc?.liabilities.vendorPayables ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => router.push('/customers/b2c')}
                      className="inline-flex items-center gap-1 font-medium hover:underline text-gray-900"
                    >
                      B2C Refundable Security Deposits
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                    <p className="text-xs text-gray-500">
                      75% refundable of {formatCurrency(meta?.b2cGrossSecurityDeposits ?? 0)} held on active B2C cylinders (25% non-refundable retention)
                    </p>
                  </TableCell>
                  <TableCell className="text-right font-semibold text-rose-700">
                    {formatCurrency(calc?.liabilities.b2cSecurityDeposits ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => router.push('/customers/b2b')}
                      className="inline-flex items-center gap-1 font-medium hover:underline text-gray-900"
                    >
                      B2B Customer Advance Credits
                      <ArrowUpRightIcon className="w-3.5 h-3.5 text-gray-400" />
                    </button>
                    <p className="text-xs text-gray-500">
                      {meta?.creditB2bCustomerCount ?? 0} customers with negative/advance balance
                    </p>
                  </TableCell>
                  <TableCell className="text-right font-semibold text-rose-700">
                    {formatCurrency(calc?.liabilities.b2bCustomerAdvances ?? 0)}
                  </TableCell>
                </TableRow>

                <TableRow className="bg-rose-50/70 font-bold">
                  <TableCell className="text-rose-950">Total Liabilities</TableCell>
                  <TableCell className="text-right text-rose-800">
                    {formatCurrency(calc?.totalLiabilities ?? 0)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      {/* Capital & Drawing Ledger */}
      <Card>
        <CardHeader>
          <CardTitle>Owner Capital &amp; Drawings Ledger</CardTitle>
          <CardDescription>
            Direct owner capital entries and tagged wallet withdrawals. Personal expenses ({formatCurrency(cap?.personalExpenses ?? 0)}) are also included automatically from{' '}
            <button
              type="button"
              onClick={() => router.push('/financial/expenses')}
              className="underline font-medium text-gray-800 hover:text-gray-950"
            >
              Expenses
            </button>
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(data?.capitalEntries?.length ?? 0) === 0 ? (
            <div className="rounded-xl border border-dashed border-gray-200 p-8 text-center text-sm text-gray-500">
              No owner capital or withdrawal entries recorded yet. Click{' '}
              <button
                type="button"
                onClick={() => openModal('OPENING_CAPITAL')}
                className="font-semibold text-slate-800 underline"
              >
                Add Opening Capital
              </button>{' '}
              if you already invested money in existing stock and cash, or{' '}
              <button
                type="button"
                onClick={() => openModal('CAPITAL_INJECTION')}
                className="font-semibold text-emerald-700 underline"
              >
                Put Cash Into Wallet
              </button>{' '}
              when depositing new capital.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Entry Type</TableHead>
                  <TableHead>Wallet / Scope</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead>Recorded By</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="w-[60px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.capitalEntries.map((row) => {
                  const badge = entryBadgeProps(row.entryType);
                  const isDrawing =
                    row.entryType === 'OWNER_DRAWING' ||
                    row.entryType === 'HISTORICAL_DRAWING';
                  return (
                    <TableRow key={`${row.source}-${row.id}`}>
                      <TableCell className="whitespace-nowrap text-xs text-gray-600">
                        {formatDate(row.date)}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={badge.className}>
                          {badge.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-gray-700">
                        {row.walletName ? (
                          <span className="font-medium">{row.walletName} (Wallet)</span>
                        ) : (
                          <span>Capital Baseline</span>
                        )}
                        {row.regionName ? (
                          <span className="block text-[11px] text-gray-500">{row.regionName}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs text-gray-700 max-w-[260px]">
                        {row.notes || <span className="text-gray-400">—</span>}
                      </TableCell>
                      <TableCell className="text-xs text-gray-600">
                        {row.recordedBy || 'System Admin'}
                      </TableCell>
                      <TableCell
                        className={`text-right font-semibold whitespace-nowrap ${
                          isDrawing ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {isDrawing ? '−' : '+'} {formatCurrency(row.amount)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={deletingId === row.id}
                          onClick={() => handleDeleteEntry(row)}
                          className="h-8 w-8 p-0 text-gray-400 hover:text-rose-600"
                          aria-label="Delete capital entry"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Modal: Record Owner Capital / Drawing */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between mb-4">
              <div>
                <h2 className="text-lg font-bold text-gray-900">
                  Record Owner Capital or Drawing
                </h2>
                <p className="text-xs text-gray-500">
                  Branch scope: <span className="font-semibold text-gray-700">{data?.regionName}</span>
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsModalOpen(false)}
                className="h-8 w-8 p-0 rounded-full"
                type="button"
              >
                <span className="text-xl">×</span>
              </Button>
            </div>

            {modalError && (
              <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {modalError}
              </div>
            )}

            <form onSubmit={handleCreateEntry} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {ENTRY_TYPE_OPTIONS.map((opt) => {
                  const active = entryType === opt.type;
                  return (
                    <button
                      key={opt.type}
                      type="button"
                      onClick={() => setEntryType(opt.type)}
                      className={`text-left rounded-xl border p-3 transition-all ${
                        active
                          ? `${opt.tone} ring-2 ring-slate-900/15`
                          : 'border-gray-200 hover:border-gray-300 bg-white'
                      }`}
                    >
                      <div className="text-xs font-bold">{opt.label}</div>
                      <div className="text-[11px] opacity-80 mt-0.5 leading-snug">
                        {opt.shortDesc}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  selectedTypeConfig.affectsWallet
                    ? 'border-blue-200 bg-blue-50 text-blue-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                {selectedTypeConfig.affectsWallet ? (
                  <>
                    <span className="font-semibold">Updates Wallet Cash:</span>{' '}
                    {entryType === 'CAPITAL_INJECTION'
                      ? 'Adds this amount to the selected wallet AND increases Owner Capital Put In.'
                      : 'Subtracts this amount from the selected wallet AND adds to Owner Drawings.'}
                  </>
                ) : (
                  <>
                    <span className="font-semibold">Does Not Change Wallet Cash:</span>{' '}
                    Use this when the money is already reflected in your cylinders, stock, receivables, or starting wallet balances — prevents double-counting.
                  </>
                )}
              </div>

              {selectedTypeConfig.affectsWallet && (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">
                    {entryType === 'CAPITAL_INJECTION'
                      ? 'Destination Wallet'
                      : 'Source Wallet'}
                  </label>
                  <CustomSelect
                    value={walletCode}
                    onChange={setWalletCode}
                    options={walletOptions}
                    required
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">
                    Amount (PKR)
                  </label>
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    placeholder="e.g. 500000"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">
                    Date
                  </label>
                  <Input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">
                  Notes (Optional)
                </label>
                <Input
                  type="text"
                  maxLength={300}
                  placeholder={
                    entryType === 'OPENING_CAPITAL'
                      ? 'e.g. Starting cylinders, stock & cash on launch'
                      : 'e.g. Partner investment / Owner withdrawal'
                  }
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsModalOpen(false)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className="bg-slate-900 hover:bg-slate-800 text-white"
                >
                  {submitting ? 'Saving...' : 'Save Entry'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

