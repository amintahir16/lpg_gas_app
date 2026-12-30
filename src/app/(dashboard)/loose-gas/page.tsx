'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import toast from 'react-hot-toast';
import {
  FireIcon,
  PlusIcon,
  PencilSquareIcon,
  ArrowUturnLeftIcon,
  MagnifyingGlassIcon,
  LockClosedIcon,
  CheckCircleIcon,
  XCircleIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { CustomSelect } from '@/components/ui/select-custom';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FinancialPeriodFilter } from '@/components/FinancialPeriodFilter';
import {
  buildFinancialPeriodQuery,
  combineLocalDateAndTime,
  formatLocalDateInput,
  formatLocalTimeInput,
  nowLocalTime,
  resolveFinancialPeriod,
  todayLocalDate,
  type FinancialPeriodMode,
} from '@/lib/financial-period';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';
import {
  formatTransactionUndoWindowRemaining,
  TRANSACTION_UNDO_WINDOW_MESSAGE,
} from '@/lib/transaction-undo-window';

interface LooseGasSaleRow {
  id: string;
  billSno: string;
  date: string;
  time: string;
  customerName: string;
  customerPhone: string | null;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharges: number;
  totalAmount: number;
  costPerKg?: number;
  totalCost?: number;
  actualProfit?: number;
  paymentMethod: string;
  notes: string | null;
  createdBy: string;
  recordedByName: string;
  createdAt: string;
  updatedAt: string;
  voided: boolean;
  voidedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  canModify: boolean;
  undoWindowRemainingMs: number;
}

interface LooseGasPricingInfo {
  sellPricePerKg: number;
  plantPrice118kg: number;
  marginPerKg: number;
  categoryName: string;
  hasPlantPrice: boolean;
  costPerKg?: number;
  costBase118kg?: number;
  costSource?: 'LAST_GAS_PURCHASE' | 'PLANT_PRICE_FALLBACK';
  purchaseDate?: string | null;
  invoiceNumber?: string | null;
}

interface LooseGasSummary {
  totalKg: number;
  totalDeliveryCharges?: number;
  totalRevenue: number;
  saleCount: number;
  avgRatePerKg: number;
  totalCost?: number;
  totalProfit?: number;
}

const KG_PRESETS = [1, 2, 3, 5, 8, 10];

function formatKg(kg: number): string {
  const n = Number(kg || 0);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-PK', {
    style: 'currency',
    currency: 'PKR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Math.round(Number(amount || 0)));
}

export default function LooseGasPage() {
  const { data: session, status: sessionStatus } = useSession();
  const isSuperAdmin = session?.user?.role === 'SUPER_ADMIN';
  const { options: walletOptions, formatLabel: formatWalletLabel } = usePaymentWallets();

  // Period & list filters
  const [period, setPeriod] = useState<FinancialPeriodMode>('month');
  const [date, setDate] = useState(todayLocalDate);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [includeVoided, setIncludeVoided] = useState(false);

  // Data state
  const [sales, setSales] = useState<LooseGasSaleRow[]>([]);
  const [summary, setSummary] = useState<LooseGasSummary>({
    totalKg: 0,
    totalRevenue: 0,
    saleCount: 0,
    avgRatePerKg: 0,
  });
  const [periodLabel, setPeriodLabel] = useState('');
  const [pricing, setPricing] = useState<LooseGasPricingInfo | null>(null);
  const [loading, setLoading] = useState(true);

  // Create / Edit Modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingSale, setEditingSale] = useState<LooseGasSaleRow | null>(null);
  const [formKg, setFormKg] = useState('');
  const [formRate, setFormRate] = useState('');
  const [formDeliveryCharges, setFormDeliveryCharges] = useState('');
  const [formTotal, setFormTotal] = useState('');
  const [formMethod, setFormMethod] = useState('CASH');
  const [formDate, setFormDate] = useState(todayLocalDate);
  const [formTime, setFormTime] = useState(nowLocalTime);
  const [formCustomerName, setFormCustomerName] = useState('');
  const [formCustomerPhone, setFormCustomerPhone] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Undo / Void Modal state
  const [voidTarget, setVoidTarget] = useState<LooseGasSaleRow | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voidSubmitting, setVoidSubmitting] = useState(false);

  const resolvedLabel = useMemo(
    () => resolveFinancialPeriod({ period, date, month, year }).label,
    [period, date, month, year],
  );

  const fetchPricing = useCallback(async () => {
    try {
      const res = await fetch('/api/loose-gas/pricing', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as LooseGasPricingInfo;
        setPricing(data);
        return data;
      }
    } catch (err) {
      console.error('Failed to fetch loose gas pricing:', err);
    }
    return null;
  }, []);

  const fetchSales = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams(
        buildFinancialPeriodQuery({ period, date, month, year }),
      );
      if (search.trim()) params.set('search', search.trim());
      if (paymentFilter && paymentFilter !== 'ALL') {
        params.set('paymentMethod', paymentFilter);
      }
      if (includeVoided) params.set('includeVoided', 'true');

      const res = await fetch(`/api/loose-gas?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error('Failed to load loose gas sales');
      }
      const data = await res.json();
      setSales(data.sales || []);
      setSummary(
        data.summary || {
          totalKg: 0,
          totalRevenue: 0,
          saleCount: 0,
          avgRatePerKg: 0,
        },
      );
      setPeriodLabel(data.label || '');
    } catch (err) {
      console.error('Error loading loose gas sales:', err);
      toast.error('Failed to load loose gas sales');
    } finally {
      setLoading(false);
    }
  }, [period, date, month, year, search, paymentFilter, includeVoided]);

  useEffect(() => {
    if (sessionStatus !== 'authenticated') return;
    fetchPricing();
  }, [sessionStatus, fetchPricing]);

  useEffect(() => {
    if (sessionStatus !== 'authenticated') return;
    const handle = setTimeout(() => {
      fetchSales();
    }, search ? 200 : 0);
    return () => clearTimeout(handle);
  }, [sessionStatus, fetchSales, search]);

  const parseDelivery = (val: string) => {
    const n = parseFloat(val);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  const recomputeTotal = (kgVal: string, rateVal: string, deliveryVal: string) => {
    const kg = parseFloat(kgVal);
    const rate = parseFloat(rateVal);
    const delivery = parseDelivery(deliveryVal);
    if (Number.isFinite(kg) && kg > 0 && Number.isFinite(rate) && rate > 0) {
      setFormTotal(String(Math.round(kg * rate + delivery)));
    } else {
      setFormTotal('');
    }
  };

  const handleKgChange = (val: string) => {
    setFormKg(val);
    recomputeTotal(val, formRate, formDeliveryCharges);
  };

  const handleRateChange = (val: string) => {
    setFormRate(val);
    recomputeTotal(formKg, val, formDeliveryCharges);
  };

  const handleDeliveryChargesChange = (val: string) => {
    setFormDeliveryCharges(val);
    recomputeTotal(formKg, formRate, val);
  };

  const handleTotalChange = (val: string) => {
    setFormTotal(val);
    const kg = parseFloat(formKg);
    const total = parseFloat(val);
    const delivery = parseDelivery(formDeliveryCharges);
    if (Number.isFinite(kg) && kg > 0 && Number.isFinite(total) && total > delivery) {
      const derivedRate = Math.round(((total - delivery) / kg) * 100) / 100;
      setFormRate(String(derivedRate));
    }
  };

  const openCreateModal = async () => {
    setFormError(null);
    setEditingSale(null);
    const latestPricing = pricing || (await fetchPricing());
    const defaultRate =
      latestPricing && latestPricing.sellPricePerKg > 0
        ? String(latestPricing.sellPricePerKg)
        : '';
    setFormKg('');
    setFormRate(defaultRate);
    setFormDeliveryCharges('');
    setFormTotal('');
    setFormMethod(walletOptions[0]?.value || 'CASH');
    setFormDate(todayLocalDate());
    setFormTime(nowLocalTime());
    setFormCustomerName('');
    setFormCustomerPhone('');
    setFormNotes('');
    setFormOpen(true);
  };

  const openEditModal = (sale: LooseGasSaleRow) => {
    setFormError(null);
    setEditingSale(sale);
    setFormKg(String(sale.quantityKg));
    setFormRate(String(sale.pricePerKg));
    setFormDeliveryCharges(sale.deliveryCharges > 0 ? String(sale.deliveryCharges) : '');
    setFormTotal(String(sale.totalAmount));
    setFormMethod(sale.paymentMethod || 'CASH');
    setFormDate(formatLocalDateInput(sale.date));
    setFormTime(formatLocalTimeInput(sale.time || sale.date));
    setFormCustomerName(
      sale.customerName === 'Walk-in Customer' ? '' : sale.customerName,
    );
    setFormCustomerPhone(sale.customerPhone || '');
    setFormNotes(sale.notes || '');
    setFormOpen(true);
  };

  const handleSaveSale = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const kg = parseFloat(formKg);
    const rate = parseFloat(formRate);
    const delivery =
      formDeliveryCharges.trim() === '' ? 0 : parseFloat(formDeliveryCharges);
    const total = parseFloat(formTotal);

    if (!Number.isFinite(kg) || kg <= 0) {
      setFormError('Please enter a valid quantity in kg.');
      return;
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      setFormError('Please enter a valid selling rate per kg.');
      return;
    }
    if (!Number.isFinite(delivery) || delivery < 0) {
      setFormError('Delivery charges cannot be negative.');
      return;
    }
    if (!Number.isFinite(total) || total <= 0) {
      setFormError('Total amount must be greater than zero.');
      return;
    }
    if (total <= delivery) {
      setFormError('Total amount must be greater than delivery charges.');
      return;
    }

    const payload = {
      quantityKg: kg,
      pricePerKg: rate,
      deliveryCharges: delivery,
      totalAmount: total,
      paymentMethod: formMethod || 'CASH',
      date: formDate,
      time: combineLocalDateAndTime(formDate, formTime).toISOString(),
      customerName: formCustomerName.trim() || 'Walk-in Customer',
      customerPhone: formCustomerPhone.trim() || null,
      notes: formNotes.trim() || null,
    };

    try {
      setSubmitting(true);
      const url = editingSale
        ? `/api/loose-gas/${editingSale.id}`
        : '/api/loose-gas';
      const method = editingSale ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save loose gas sale');
      }

      toast.success(
        editingSale
          ? `Updated Bill #${editingSale.billSno}`
          : `Recorded ${formatKg(kg)}kg loose gas sale (Bill #${data.billSno})`,
      );
      setFormOpen(false);
      setEditingSale(null);
      await fetchSales();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save sale';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmVoid = async () => {
    if (!voidTarget) return;
    const trimmedReason = voidReason.trim();
    if (!trimmedReason) {
      setVoidError('Please provide a reason for voiding this sale.');
      return;
    }
    try {
      setVoidError(null);
      setVoidSubmitting(true);
      const res = await fetch(`/api/loose-gas/${voidTarget.id}/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmedReason }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to void loose gas sale');
      }
      toast.success(`Voided Loose Gas Sale Bill #${voidTarget.billSno}`);
      setVoidTarget(null);
      setVoidReason('');
      setVoidError(null);
      await fetchSales();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to void sale';
      setVoidError(msg);
      toast.error(msg);
    } finally {
      setVoidSubmitting(false);
    }
  };

  const filterMethodOptions = useMemo(
    () => [{ value: 'ALL', label: 'All Methods' }, ...walletOptions],
    [walletOptions],
  );

  const formWalletOptions = useMemo(() => {
    if (!formMethod) return walletOptions;
    const exists = walletOptions.some((o) => o.value === formMethod);
    if (exists) return walletOptions;
    return [
      ...walletOptions,
      {
        value: formMethod,
        label: `${formatWalletLabel(formMethod)} (Inactive)`,
      },
    ];
  }, [walletOptions, formMethod, formatWalletLabel]);

  const previewCost = useMemo(() => {
    if (!isSuperAdmin || !pricing?.costPerKg) return null;
    const kg = parseFloat(formKg);
    const total = parseFloat(formTotal);
    if (!Number.isFinite(kg) || kg <= 0 || !Number.isFinite(total) || total <= 0) {
      return null;
    }
    const costPerKg = editingSale?.costPerKg ?? pricing.costPerKg;
    const totalCost = Math.round(costPerKg * kg * 100) / 100;
    const profit = Math.round((total - totalCost) * 100) / 100;
    return { costPerKg, totalCost, profit };
  }, [isSuperAdmin, pricing, formKg, formTotal, editingSale]);

  return (
    <div className="space-y-6 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2.5">
            <FireIcon className="w-7 h-7 text-amber-600 shrink-0" />
            Loose Gas Sales
          </h1>
          <p className="text-sm text-gray-600 mt-0.5">
            Record warehouse walk-in gas sales in kg (separate from cylinder inventory)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <FinancialPeriodFilter
            period={period}
            date={date}
            month={month}
            year={year}
            onPeriodChange={setPeriod}
            onDateChange={setDate}
            onMonthChange={setMonth}
            onYearChange={setYear}
          />
          <Button
            onClick={openCreateModal}
            className="h-9 px-4 text-sm font-semibold bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white shadow-sm whitespace-nowrap"
          >
            <PlusIcon className="w-4 h-4 mr-1.5" />
            New Gas Sale
          </Button>
        </div>
      </div>

      {/* Live Pricing Strip */}
      {pricing && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50/70 px-4 py-3 text-xs text-amber-900">
          <div className="flex flex-wrap items-center gap-2">
            <InformationCircleIcon className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>Default Rate ({pricing.categoryName}):</strong>{' '}
              {pricing.hasPlantPrice ? (
                <>
                  <span className="font-bold text-amber-950">
                    Rs {pricing.sellPricePerKg.toLocaleString('en-PK')}/kg
                  </span>{' '}
                  <span className="text-amber-700">
                    (Plant 11.8kg: Rs {pricing.plantPrice118kg.toLocaleString('en-PK')} + Margin Rs{' '}
                    {pricing.marginPerKg}/kg)
                  </span>
                </>
              ) : (
                <span className="text-rose-700 font-medium">
                  No Daily Plant Price set — enter rate manually per sale
                </span>
              )}
            </span>
          </div>
          {isSuperAdmin && pricing.costPerKg !== undefined && pricing.costPerKg > 0 && (
            <div className="text-amber-800">
              <strong>Cost Basis:</strong> Rs {pricing.costPerKg.toLocaleString('en-PK')}/kg{' '}
              <span className="text-amber-700">
                (
                {pricing.costSource === 'LAST_GAS_PURCHASE'
                  ? `Last Gas Purchase${pricing.invoiceNumber ? ` #${pricing.invoiceNumber}` : ''}`
                  : 'Plant Price Fallback'}
                )
              </span>
            </div>
          )}
        </div>
      )}

      {/* KPI Cards */}
      <div
        className={`grid grid-cols-1 gap-4 ${
          isSuperAdmin ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'
        }`}
      >
        <Card className="border-0 shadow-sm bg-gradient-to-br from-amber-500 to-orange-600">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-amber-100">Total Gas Sold</p>
            <p className="text-2xl font-bold text-white mt-1">
              {formatKg(summary.totalKg)} kg
            </p>
            <p className="text-xs text-amber-100 mt-1.5">
              {summary.saleCount} sale{summary.saleCount === 1 ? '' : 's'} in{' '}
              {periodLabel || resolvedLabel}
            </p>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-gradient-to-br from-emerald-500 to-emerald-600">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-emerald-100">Total Revenue</p>
            <p className="text-2xl font-bold text-white mt-1">
              {formatCurrency(summary.totalRevenue)}
            </p>
            <p className="text-xs text-emerald-100 mt-1.5">
              {(summary.totalDeliveryCharges || 0) > 0
                ? `100% paid at sale time • Incl. ${formatCurrency(summary.totalDeliveryCharges || 0)} delivery`
                : '100% paid at sale time'}
            </p>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-gradient-to-br from-blue-500 to-indigo-600">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-blue-100">Average Rate</p>
            <p className="text-2xl font-bold text-white mt-1">
              {summary.avgRatePerKg > 0 ? `Rs ${summary.avgRatePerKg.toLocaleString('en-PK')}/kg` : '—'}
            </p>
            <p className="text-xs text-blue-100 mt-1.5">Weighted across period sales</p>
          </CardContent>
        </Card>

        {isSuperAdmin && (
          <Card className="border-0 shadow-sm bg-gradient-to-br from-violet-500 to-purple-600">
            <CardContent className="p-5">
              <p className="text-xs font-medium text-violet-100">Estimated Profit</p>
              <p className="text-2xl font-bold text-white mt-1">
                {formatCurrency(summary.totalProfit || 0)}
              </p>
              <p className="text-xs text-violet-100 mt-1.5">
                Cost: {formatCurrency(summary.totalCost || 0)}
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Filters + Table */}
      <Card className="border shadow-sm bg-white">
        <CardHeader className="pb-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <CardTitle className="text-base font-bold text-gray-900">
                Sales History
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Showing {sales.length} record{sales.length === 1 ? '' : 's'} for{' '}
                {periodLabel || resolvedLabel}
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="relative w-full sm:w-64">
                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search bill, customer, notes..."
                  className="pl-9 h-9 text-sm"
                />
              </div>

              <div className="w-48">
                <CustomSelect
                  value={paymentFilter}
                  onChange={setPaymentFilter}
                  options={filterMethodOptions}
                  buttonClassName="h-9 text-sm"
                />
              </div>

              <label className="h-9 inline-flex items-center gap-2 text-xs font-medium text-gray-700 cursor-pointer select-none px-3 rounded-md border border-gray-200 bg-white hover:bg-gray-50 transition-colors">
                <input
                  type="checkbox"
                  checked={includeVoided}
                  onChange={(e) => setIncludeVoided(e.target.checked)}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                Show Voided
              </label>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {loading ? (
            <div className="py-12 text-center text-sm text-gray-500">
              Loading loose gas sales...
            </div>
          ) : sales.length === 0 ? (
            <div className="py-12 text-center">
              <FireIcon className="w-10 h-10 text-gray-300 mx-auto mb-2" />
              <p className="text-sm font-medium text-gray-700">
                No loose gas sales recorded for this period
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Click &quot;New Gas Sale&quot; to record a walk-in kg sale.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[1040px] text-sm [&_th]:h-11 [&_th]:px-4 [&_th]:text-xs [&_td]:px-4 [&_td]:py-3">
                <TableHeader className="bg-gray-50/70">
                  <TableRow>
                    <TableHead className="font-semibold text-gray-700">Bill #</TableHead>
                    <TableHead className="font-semibold text-gray-700">Date &amp; Time</TableHead>
                    <TableHead className="font-semibold text-gray-700">Customer</TableHead>
                    <TableHead className="font-semibold text-gray-700 text-right">Qty (kg)</TableHead>
                    <TableHead className="font-semibold text-gray-700 text-right">Rate / kg</TableHead>
                    <TableHead className="font-semibold text-gray-700 text-right">Delivery</TableHead>
                    <TableHead className="font-semibold text-gray-700 text-right">Total</TableHead>
                    {isSuperAdmin && (
                      <TableHead className="font-semibold text-gray-700 text-right">Profit</TableHead>
                    )}
                    <TableHead className="font-semibold text-gray-700">Payment</TableHead>
                    <TableHead className="font-semibold text-gray-700">By</TableHead>
                    <TableHead className="font-semibold text-gray-700">Status</TableHead>
                    <TableHead className="font-semibold text-gray-700 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sales.map((sale) => {
                    const d = new Date(sale.time || sale.date);
                    const dateText = d.toLocaleDateString('en-PK', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    });
                    const timeText = d.toLocaleTimeString('en-PK', {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: true,
                    });
                    const remainingLabel =
                      !sale.voided && !isSuperAdmin && sale.canModify
                        ? formatTransactionUndoWindowRemaining(sale.undoWindowRemainingMs)
                        : '';

                    return (
                      <TableRow
                        key={sale.id}
                        className={
                          sale.voided
                            ? 'bg-rose-50/30 text-gray-400'
                            : 'hover:bg-gray-50/60'
                        }
                      >
                        <TableCell className="font-semibold text-gray-900">
                          #{sale.billSno}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div className="text-sm text-gray-800">{dateText}</div>
                          <div className="text-xs text-gray-400">{timeText}</div>
                        </TableCell>
                        <TableCell className="max-w-[220px]">
                          <div className="font-medium text-gray-900 truncate">
                            {sale.customerName}
                          </div>
                          {sale.customerPhone && (
                            <div className="text-xs text-gray-500">
                              {sale.customerPhone}
                            </div>
                          )}
                          {sale.notes && (
                            <div
                              className="text-xs text-gray-400 truncate"
                              title={sale.notes}
                            >
                              {sale.notes}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-amber-700">
                          {formatKg(sale.quantityKg)} kg
                        </TableCell>
                        <TableCell className="text-right text-gray-700">
                          Rs {Math.round(sale.pricePerKg).toLocaleString('en-PK')}
                        </TableCell>
                        <TableCell className="text-right text-gray-700">
                          {sale.deliveryCharges > 0 ? (
                            formatCurrency(sale.deliveryCharges)
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-bold text-gray-900">
                          {formatCurrency(sale.totalAmount)}
                        </TableCell>
                        {isSuperAdmin && (
                          <TableCell className="text-right font-semibold text-violet-700">
                            {formatCurrency(sale.actualProfit || 0)}
                          </TableCell>
                        )}
                        <TableCell>
                          <Badge
                            variant="outline"
                            className="text-xs font-medium bg-slate-50 border-slate-200 text-slate-700 whitespace-nowrap"
                          >
                            {formatWalletLabel(sale.paymentMethod)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-gray-600">
                          {sale.recordedByName}
                        </TableCell>
                        <TableCell>
                          {sale.voided ? (
                            <div>
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-800">
                                <XCircleIcon className="w-3.5 h-3.5 mr-1" />
                                Voided
                              </span>
                              {sale.voidReason && (
                                <div
                                  className="text-[11px] text-rose-600 mt-0.5 max-w-[140px] truncate"
                                  title={sale.voidReason}
                                >
                                  {sale.voidReason}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                              <CheckCircleIcon className="w-3.5 h-3.5 mr-1" />
                              Paid
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {!sale.voided ? (
                            <div className="inline-flex items-center gap-2">
                              {sale.canModify ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-8 px-3 text-xs font-medium"
                                    onClick={() => openEditModal(sale)}
                                    title={
                                      remainingLabel
                                        ? `Edit (${remainingLabel})`
                                        : 'Edit sale'
                                    }
                                  >
                                    <PencilSquareIcon className="w-3.5 h-3.5 mr-1.5" />
                                    Edit
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-8 px-3 text-xs font-medium text-rose-700 border-rose-200 hover:bg-rose-50 hover:border-rose-300"
                                    onClick={() => {
                                      setVoidTarget(sale);
                                      setVoidReason('');
                                      setVoidError(null);
                                    }}
                                    title={
                                      remainingLabel
                                        ? `Undo / Void (${remainingLabel})`
                                        : 'Undo / Void sale'
                                    }
                                  >
                                    <ArrowUturnLeftIcon className="w-3.5 h-3.5 mr-1.5" />
                                    Undo
                                  </Button>
                                </>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1.5 text-xs text-gray-400 px-2.5 py-1"
                                  title={TRANSACTION_UNDO_WINDOW_MESSAGE}
                                >
                                  <LockClosedIcon className="w-3.5 h-3.5" />
                                  Locked
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-gray-400">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create / Edit Modal */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[540px] rounded-xl p-0 overflow-hidden max-h-[90vh] flex flex-col">
          <DialogHeader className="px-5 pt-4 pb-3 pr-11 border-b border-gray-100 bg-gray-50/60">
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-gray-900">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700 shrink-0">
                <FireIcon className="w-4 h-4" />
              </div>
              {editingSale
                ? `Edit Loose Gas Sale #${editingSale.billSno}`
                : 'New Loose Gas Sale'}
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500 mt-0.5">
              Sell warehouse loose gas by weight (kg). Paid immediately; cylinder inventory is untouched.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveSale} className="flex flex-col flex-1 min-h-0">
            <div className="px-5 py-3.5 space-y-3 overflow-y-auto">
              {formError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  {formError}
                </div>
              )}

              {/* Quick Kg Presets */}
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-700">
                  Quick Quantity (kg)
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {KG_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      variant="outline"
                      size="sm"
                      className={`h-7 px-2.5 text-xs font-medium rounded-lg transition-colors ${
                        parseFloat(formKg) === preset
                          ? 'border-blue-600 bg-blue-50 text-blue-700 font-semibold'
                          : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                      }`}
                      onClick={() => handleKgChange(String(preset))}
                    >
                      {preset} kg
                    </Button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="lg-qty" className="text-xs font-medium text-gray-700">
                    Quantity (kg) *
                  </Label>
                  <Input
                    id="lg-qty"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={formKg}
                    onChange={(e) => handleKgChange(e.target.value)}
                    placeholder="e.g. 2.5"
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="lg-rate" className="text-xs font-medium text-gray-700">
                    Rate / kg (Rs) *
                  </Label>
                  <Input
                    id="lg-rate"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={formRate}
                    onChange={(e) => handleRateChange(e.target.value)}
                    placeholder="e.g. 470"
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="lg-delivery" className="text-xs font-medium text-gray-700">
                    Delivery Charges (Rs)
                  </Label>
                  <Input
                    id="lg-delivery"
                    type="number"
                    step="1"
                    min="0"
                    value={formDeliveryCharges}
                    onChange={(e) => handleDeliveryChargesChange(e.target.value)}
                    placeholder="0"
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="lg-total" className="text-xs font-medium text-gray-700">
                    Total (Rs) *
                  </Label>
                  <Input
                    id="lg-total"
                    type="number"
                    step="1"
                    min="1"
                    required
                    value={formTotal}
                    onChange={(e) => handleTotalChange(e.target.value)}
                    placeholder="Auto"
                    className="h-9 px-3 py-1.5 text-sm font-semibold text-gray-900 bg-gray-50/50 focus:bg-white transition-colors"
                  />
                  {(() => {
                    const delivery = parseDelivery(formDeliveryCharges);
                    const total = parseFloat(formTotal);
                    if (delivery > 0 && Number.isFinite(total) && total > delivery) {
                      return (
                        <p className="text-[11px] text-gray-500">
                          Gas {formatCurrency(total - delivery)} + Delivery {formatCurrency(delivery)}
                        </p>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>

              {previewCost && (
                <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-3 py-2 text-xs text-violet-900 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Cost: <strong>{formatCurrency(previewCost.totalCost)}</strong> (Rs{' '}
                    {previewCost.costPerKg}/kg)
                  </span>
                  <span className="font-semibold text-violet-800">
                    Est. Profit: {formatCurrency(previewCost.profit)}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-700">
                    Payment Method *
                  </Label>
                  <CustomSelect
                    value={formMethod}
                    onChange={setFormMethod}
                    options={formWalletOptions}
                    buttonClassName="h-9 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lg-date" className="text-xs font-medium text-gray-700">
                    Date *
                  </Label>
                  <Input
                    id="lg-date"
                    type="date"
                    required
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lg-time" className="text-xs font-medium text-gray-700">
                    Time *
                  </Label>
                  <Input
                    id="lg-time"
                    type="time"
                    required
                    value={formTime}
                    onChange={(e) => setFormTime(e.target.value)}
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="lg-customer" className="text-xs font-medium text-gray-700">
                    Customer Name (Optional)
                  </Label>
                  <Input
                    id="lg-customer"
                    value={formCustomerName}
                    onChange={(e) => setFormCustomerName(e.target.value)}
                    placeholder="Walk-in Customer"
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lg-phone" className="text-xs font-medium text-gray-700">
                    Phone (Optional)
                  </Label>
                  <Input
                    id="lg-phone"
                    value={formCustomerPhone}
                    onChange={(e) => setFormCustomerPhone(e.target.value)}
                    placeholder="03xx-xxxxxxx"
                    className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="lg-notes" className="text-xs font-medium text-gray-700">
                  Notes (Optional)
                </Label>
                <Input
                  id="lg-notes"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="e.g. Small stove cylinder refill at warehouse"
                  className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
                />
              </div>
            </div>

            <div className="px-5 py-3 bg-gray-50/70 border-t border-gray-100 flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setFormOpen(false)}
                disabled={submitting}
                className="h-9 px-4 text-sm font-medium"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="h-9 px-5 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm"
              >
                {submitting
                  ? 'Saving...'
                  : editingSale
                    ? 'Save Changes'
                    : 'Record Sale'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Undo / Void Confirmation Modal */}
      <Dialog
        open={!!voidTarget}
        onOpenChange={(open) => {
          if (!open) {
            setVoidTarget(null);
            setVoidError(null);
          }
        }}
      >
        <DialogContent className="max-w-md rounded-xl p-0 overflow-hidden">
          <DialogHeader className="px-5 pt-4 pb-3 pr-11 border-b border-gray-100 bg-rose-50/40">
            <DialogTitle className="text-rose-700 flex items-center gap-2 text-base font-bold">
              <ArrowUturnLeftIcon className="w-5 h-5 shrink-0" />
              Void Loose Gas Sale #{voidTarget?.billSno}
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-600 mt-0.5">
              This reverses{' '}
              <strong className="text-gray-800">
                {voidTarget ? `${formatKg(voidTarget.quantityKg)}kg` : ''}
              </strong>{' '}
              (
              <strong className="text-gray-800">
                {voidTarget ? formatCurrency(voidTarget.totalAmount) : ''}
              </strong>
              ) from revenue, profit, and{' '}
              <strong className="text-gray-800">
                {voidTarget ? formatWalletLabel(voidTarget.paymentMethod) : ''}
              </strong>{' '}
              wallet balance.
            </DialogDescription>
          </DialogHeader>

          <div className="px-5 py-3.5 space-y-3">
            {voidError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {voidError}
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="lg-void-reason" className="text-xs font-medium text-gray-700">
                Reason <span className="text-rose-600">*</span>
              </Label>
              <Input
                id="lg-void-reason"
                required
                value={voidReason}
                onChange={(e) => {
                  setVoidReason(e.target.value);
                  if (voidError) setVoidError(null);
                }}
                placeholder="e.g. Wrong weight entered"
                className="h-9 px-3 py-1.5 text-sm bg-gray-50/50 focus:bg-white transition-colors"
              />
            </div>
          </div>

          <div className="px-5 py-3 bg-gray-50/70 border-t border-gray-100 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setVoidTarget(null);
                setVoidError(null);
              }}
              disabled={voidSubmitting}
              className="h-9 px-4 text-sm font-medium"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleConfirmVoid}
              disabled={voidSubmitting || !voidReason.trim()}
              className="h-9 px-5 text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-sm"
            >
              {voidSubmitting ? 'Voiding...' : 'Confirm Void'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
