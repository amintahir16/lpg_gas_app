'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { CustomSelect } from '@/components/ui/select-custom';
import { FinancialPeriodFilter } from '@/components/FinancialPeriodFilter';
import { StatCardsSkeleton, TableSkeleton } from '@/components/skeletons';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ChartBarIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DocumentArrowDownIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  MagnifyingGlassIcon,
  ShareIcon,
} from '@heroicons/react/24/outline';
import {
  resolveFinancialPeriod,
  todayLocalDate,
  type FinancialPeriodMode,
} from '@/lib/financial-period';
import { downloadPdfBlob, sharePdfBlob } from '@/lib/sharePdf';
import {
  buildCustomerInsightsPdf,
  type CustomerInsightsPdfSummary,
} from '@/lib/customer-insights-pdf';
import type {
  CustomerCohort,
  CustomerValueTier,
  ScoredCustomerInsight,
} from '@/lib/customer-value-scoring';

type InsightCustomer = Omit<ScoredCustomerInsight, 'realizedProfit'> & {
  realizedProfit: number | null;
};

interface InsightsResponse {
  period: FinancialPeriodMode;
  label: string;
  branchName: string | null;
  canViewProfit: boolean;
  summary: CustomerInsightsPdfSummary;
  customers: InsightCustomer[];
}

type SortKey =
  | 'SCORE_DESC'
  | 'SCORE_ASC'
  | 'RECEIVABLES_DESC'
  | 'TOTAL_IN_DESC'
  | 'TOTAL_OUT_DESC'
  | 'DELIVERED_DESC'
  | 'RETURNED_DESC'
  | 'HOLDINGS_DESC'
  | 'TURNOVER_DESC';

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'SCORE_DESC', label: 'Value Score (High → Low)' },
  { value: 'SCORE_ASC', label: 'Value Score (Low → High)' },
  { value: 'RECEIVABLES_DESC', label: 'Receivables (High → Low)' },
  { value: 'TOTAL_IN_DESC', label: 'Total In (High → Low)' },
  { value: 'TOTAL_OUT_DESC', label: 'Total Out (High → Low)' },
  { value: 'DELIVERED_DESC', label: 'Cylinders Delivered' },
  { value: 'RETURNED_DESC', label: 'Cylinders Returned' },
  { value: 'HOLDINGS_DESC', label: 'Holdings (High → Low)' },
  { value: 'TURNOVER_DESC', label: 'Cylinder Turnover' },
];

const TIER_META: Record<
  CustomerValueTier,
  {
    label: string;
    short: string;
    badgeClass: string;
    cardBorder: string;
    cardActive: string;
    countClass: string;
    barClass: string;
    hint: string;
  }
> = {
  VIP: {
    label: 'VIP / Champions',
    short: 'VIP',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    cardBorder: 'border-emerald-100 hover:border-emerald-300',
    cardActive: 'ring-2 ring-emerald-500 border-emerald-400 bg-emerald-50/40',
    countClass: 'text-emerald-700',
    barClass: 'bg-emerald-500',
    hint: 'Score 75–100 · Top value',
  },
  CORE: {
    label: 'Core / Steady',
    short: 'Core',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    cardBorder: 'border-blue-100 hover:border-blue-300',
    cardActive: 'ring-2 ring-blue-500 border-blue-400 bg-blue-50/40',
    countClass: 'text-blue-700',
    barClass: 'bg-blue-500',
    hint: 'Score 48–74 · Reliable',
  },
  AT_RISK: {
    label: 'Payment / Asset Risk',
    short: 'Pay/Asset Risk',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
    cardBorder: 'border-red-100 hover:border-red-300',
    cardActive: 'ring-2 ring-red-500 border-red-400 bg-red-50/40',
    countClass: 'text-red-700',
    barClass: 'bg-red-500',
    hint: 'Overdue debt or 30d+ idle cyl',
  },
  LOW_PRIORITY: {
    label: 'Low Priority',
    short: 'Low Priority',
    badgeClass: 'bg-gray-100 text-gray-700 border-gray-200',
    cardBorder: 'border-gray-200 hover:border-gray-300',
    cardActive: 'ring-2 ring-gray-500 border-gray-400 bg-gray-100/70',
    countClass: 'text-gray-700',
    barClass: 'bg-gray-400',
    hint: 'Score < 48 · Low volume/idle',
  },
  NEW: {
    label: 'New',
    short: 'New',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    cardBorder: 'border-amber-100 hover:border-amber-300',
    cardActive: 'ring-2 ring-amber-500 border-amber-400 bg-amber-50/40',
    countClass: 'text-amber-700',
    barClass: 'bg-amber-500',
    hint: '≤ 14 days · Grace period',
  },
};

const TIER_ORDER: CustomerValueTier[] = ['VIP', 'CORE', 'AT_RISK', 'LOW_PRIORITY', 'NEW'];

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-PK', {
    style: 'currency',
    currency: 'PKR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Math.round(amount || 0));
}

export default function CustomerInsightsPage() {
  const router = useRouter();
  const [period, setPeriod] = useState<FinancialPeriodMode>('month');
  const [date, setDate] = useState(todayLocalDate);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());

  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState<'download' | 'share' | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [cohortFilter, setCohortFilter] = useState<'ALL' | CustomerCohort>('ALL');
  const [tierFilter, setTierFilter] = useState<'ALL' | CustomerValueTier>('ALL');
  const [sortKey, setSortKey] = useState<SortKey>('SCORE_DESC');
  const [showMethodology, setShowMethodology] = useState(false);

  const periodLabel = useMemo(
    () => resolveFinancialPeriod({ period, date, month, year }).label,
    [period, date, month, year],
  );

  const fetchInsights = async () => {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        period,
        date,
        month: month.toString(),
        year: year.toString(),
      });
      const res = await fetch(`/api/customers/insights?${params.toString()}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to load customer insights');
      }
      const json: InsightsResponse = await res.json();
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInsights();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, date, month, year]);

  const filteredCustomers = useMemo(() => {
    const list = data?.customers || [];
    const q = searchTerm.trim().toLowerCase();

    const filtered = list.filter((c) => {
      if (cohortFilter !== 'ALL' && c.cohort !== cohortFilter) return false;
      if (tierFilter !== 'ALL' && c.tier !== tierFilter) return false;
      if (q) {
        const hay = `${c.name} ${c.contactPerson || ''} ${c.phone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      switch (sortKey) {
        case 'SCORE_ASC':
          return a.score - b.score || a.totalIn - b.totalIn;
        case 'RECEIVABLES_DESC':
          return b.receivables - a.receivables || b.score - a.score;
        case 'TOTAL_IN_DESC':
          return b.totalIn - a.totalIn || b.score - a.score;
        case 'TOTAL_OUT_DESC':
          return b.totalOut - a.totalOut || b.score - a.score;
        case 'DELIVERED_DESC':
          return b.cylindersDelivered - a.cylindersDelivered || b.totalKgDelivered - a.totalKgDelivered;
        case 'RETURNED_DESC':
          return b.cylindersReturned - a.cylindersReturned || b.score - a.score;
        case 'HOLDINGS_DESC':
          return b.holdings - a.holdings || b.receivables - a.receivables;
        case 'TURNOVER_DESC':
          return (
            (b.cylinderTurnover ?? -1) - (a.cylinderTurnover ?? -1) ||
            b.cylindersDelivered - a.cylindersDelivered
          );
        case 'SCORE_DESC':
        default:
          return b.score - a.score || b.totalIn - a.totalIn;
      }
    });

    return sorted;
  }, [data?.customers, cohortFilter, tierFilter, searchTerm, sortKey]);

  const filteredTotals = useMemo(() => {
    return filteredCustomers.reduce(
      (acc, c) => {
        acc.totalOut += c.totalOut;
        acc.totalIn += c.totalIn;
        acc.receivables += c.receivables;
        acc.delivered += c.cylindersDelivered;
        acc.kg += c.totalKgDelivered;
        acc.returned += c.cylindersReturned;
        acc.holdings += c.holdings;
        acc.profit += c.realizedProfit ?? 0;
        return acc;
      },
      {
        totalOut: 0,
        totalIn: 0,
        receivables: 0,
        delivered: 0,
        kg: 0,
        returned: 0,
        holdings: 0,
        profit: 0,
      },
    );
  }, [filteredCustomers]);

  const handleExportPdf = async (mode: 'download' | 'share') => {
    if (!data) return;
    setPdfBusy(mode);
    try {
      const blob = buildCustomerInsightsPdf({
        periodLabel: data.label || periodLabel,
        branchName: data.branchName,
        cohortFilter,
        tierFilter,
        canViewProfit: data.canViewProfit,
        summary: data.summary,
        customers: filteredCustomers,
      });
      const safePeriod = (data.label || periodLabel).replace(/[^a-zA-Z0-9_-]+/g, '_');
      const fileName = `Customer-Insights-${safePeriod}.pdf`;
      if (mode === 'share') {
        await sharePdfBlob({
          blob,
          fileName,
          title: `Customer Insights — ${data.label || periodLabel}`,
          text: `Customer value ranking report for ${data.label || periodLabel}`,
        });
      } else {
        await downloadPdfBlob(blob, fileName);
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to generate PDF report');
    } finally {
      setPdfBusy(null);
    }
  };

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto pb-6">
      {/* Header & Period Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push('/customers')}
            className="h-9 px-2.5 shrink-0"
            title="Back to Customers"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
              <ChartBarIcon className="w-6 h-6 text-indigo-600" />
              Customer Insights
            </h1>
            <p className="mt-0.5 text-sm text-gray-500">
              {data?.branchName ? `${data.branchName} · ` : ''}
              {data?.label || periodLabel} — B2B &amp; B2C value ranking scored in separate cohorts
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            onClick={fetchInsights}
            variant="outline"
            size="sm"
            className="h-9"
            disabled={loading}
          >
            <ArrowPathIcon className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh'}
          </Button>
          <Button
            onClick={() => handleExportPdf('share')}
            variant="outline"
            size="sm"
            className="h-9 px-2.5"
            disabled={loading || !data || pdfBusy !== null}
            title="Share PDF"
          >
            <ShareIcon className="w-4 h-4" />
          </Button>
          <Button
            onClick={() => handleExportPdf('download')}
            size="sm"
            className="h-9 bg-blue-600 hover:bg-blue-700 text-white shadow-sm"
            disabled={loading || !data || pdfBusy !== null}
          >
            <DocumentArrowDownIcon className="w-4 h-4 mr-1.5" />
            {pdfBusy === 'download' ? 'Generating...' : 'Download PDF'}
          </Button>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-red-800 text-sm font-medium">
              <ExclamationTriangleIcon className="w-5 h-5 text-red-500 shrink-0" />
              {error}
            </div>
            <Button size="sm" variant="outline" onClick={fetchInsights}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Tier Summary Cards */}
      {loading && !data ? (
        <StatCardsSkeleton />
      ) : (
        data && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {TIER_ORDER.map((tier) => {
              const meta = TIER_META[tier];
              const count = data.summary.byTier[tier] || 0;
              const isActive = tierFilter === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setTierFilter(isActive ? 'ALL' : tier)}
                  className={`text-left rounded-xl border bg-white p-3.5 shadow-sm transition-all cursor-pointer ${
                    isActive ? meta.cardActive : meta.cardBorder
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 truncate">
                      {meta.label}
                    </span>
                    <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${meta.badgeClass}`}>
                      {meta.short}
                    </Badge>
                  </div>
                  <div className={`mt-1.5 text-2xl font-bold tabular-nums ${meta.countClass}`}>
                    {count}
                  </div>
                  <div className="mt-1 text-[10px] text-gray-500 truncate">
                    {tier === 'VIP'
                      ? `${data.summary.vipRevenueSharePct}% of Total In`
                      : tier === 'AT_RISK' && data.summary.atRiskReceivables > 0
                        ? `${formatCurrency(data.summary.atRiskReceivables)} receivables at risk`
                        : meta.hint}
                  </div>
                </button>
              );
            })}
          </div>
        )
      )}

      {/* Collapsible Methodology Panel */}
      <Card className="border-indigo-100 bg-indigo-50/40 shadow-sm">
        <button
          type="button"
          onClick={() => setShowMethodology((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-xs font-semibold text-indigo-900">
            <InformationCircleIcon className="w-4 h-4 text-indigo-600 shrink-0" />
            Scoring Factors &amp; Methodology (6 Core Metrics + 7 Data-Science Signals)
          </span>
          {showMethodology ? (
            <ChevronUpIcon className="w-4 h-4 text-indigo-600 shrink-0" />
          ) : (
            <ChevronDownIcon className="w-4 h-4 text-indigo-600 shrink-0" />
          )}
        </button>
        {showMethodology && (
          <CardContent className="pt-0 pb-4 px-4 text-xs text-gray-700 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <p className="font-semibold text-gray-900">Why B2B &amp; B2C are scored separately</p>
              <p>
                Industrial B2B accounts use credit and uncollateralized cylinders, while B2C homes pay on delivery with security deposits. Percentile-ranking each cohort separately prevents large B2B factories from pushing every home customer into Low Priority.
              </p>
              <p className="font-semibold text-gray-900 pt-1">Core metrics included</p>
              <p>Receivables, Total In (cash collected), Total Out (billed sales), Cylinders Delivered, Cylinders Returned, and Current Holdings.</p>
            </div>
            <div className="space-y-1.5">
              <p className="font-semibold text-gray-900">Additional ranking factors captured</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li><strong>Realized Profit</strong> — Rewards true margin earned, not just high-revenue sales.</li>
                <li><strong>LPG Gas Volume (kg)</strong> — Weights all cylinder capacities (6kg, 11.8kg, 15kg, 30kg, 45.4kg &amp; custom) by actual kg delivered.</li>
                <li><strong>Order Frequency</strong> — Separates steady repeat buyers from one-off spikes.</li>
                <li><strong>Recency</strong> — Exponential decay from the customer&apos;s latest transaction across all history.</li>
                <li><strong>Cylinder Asset Turnover (B2B)</strong> — <code>Delivered ÷ Holdings</code> tracks uncollateralized steel asset velocity for B2B; B2C homes are scored on refill volume, frequency, recency, and active security retention instead.</li>
                <li><strong>Payment / Asset Risk (B2B)</strong> — Flags balances overdue past payment terms (default 30d), cylinders unreturned &gt; 30d, &lt; 65% collection on sales, or credit-limit breaches. B2C churn (security returned / 60d+ idle) is shown as a signal pill.</li>
                <li><strong>Discount Erosion</strong> — Penalizes accounts requiring heavy bill/balance concessions.</li>
              </ul>
            </div>
          </CardContent>
        )}
      </Card>

      {/* Filters & Search */}
      <Card className="border-0 shadow-sm bg-white">
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <Input
                placeholder="Search by customer name, contact, or phone..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 h-9 text-sm"
              />
            </div>
            <div className="w-full md:w-64 shrink-0">
              <CustomSelect
                value={sortKey}
                onChange={(val) => setSortKey(val as SortKey)}
                options={SORT_OPTIONS}
                className="h-9 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg bg-gray-100 p-0.5 text-xs font-medium">
              {([
                { id: 'ALL', label: 'All Categories' },
                { id: 'B2B', label: 'B2B Industries' },
                { id: 'B2C', label: 'B2C Homes' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCohortFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-md transition-colors ${
                    cohortFilter === tab.id
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="inline-flex flex-wrap rounded-lg bg-gray-100 p-0.5 text-xs font-medium">
              <button
                type="button"
                onClick={() => setTierFilter('ALL')}
                className={`px-2.5 py-1.5 rounded-md transition-colors ${
                  tierFilter === 'ALL'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                All Tiers
              </button>
              {TIER_ORDER.map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setTierFilter(tier)}
                  className={`px-2.5 py-1.5 rounded-md transition-colors ${
                    tierFilter === tier
                      ? 'bg-white text-gray-900 shadow-sm'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {TIER_META[tier].short}
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Ranked Table */}
      <Card className="border shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-bold text-gray-900">
            Customer Value Ranking
          </CardTitle>
          <CardDescription className="text-xs">
            Showing {filteredCustomers.length} customer{filteredCustomers.length === 1 ? '' : 's'} — click any row to open full customer ledger
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading && !data ? (
            <div className="p-4">
              <TableSkeleton />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[1040px] text-xs [&_th]:h-10 [&_th]:px-3 [&_td]:px-3 [&_td]:py-2.5">
                <TableHeader className="bg-gray-50/70">
                  <TableRow>
                    <TableHead className="w-10 text-center font-semibold text-gray-700">#</TableHead>
                    <TableHead className="font-semibold text-gray-700">Customer</TableHead>
                    <TableHead className="font-semibold text-gray-700">Type</TableHead>
                    <TableHead className="font-semibold text-gray-700">Tier</TableHead>
                    <TableHead className="font-semibold text-gray-700 w-28">Score</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Total Out</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Total In</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Receivables</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Delivered</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Returned</TableHead>
                    <TableHead className="text-right font-semibold text-gray-700">Holdings</TableHead>
                    {data?.canViewProfit && (
                      <TableHead className="text-right font-semibold text-gray-700">Profit</TableHead>
                    )}
                    <TableHead className="font-semibold text-gray-700">Key Signals</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredCustomers.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={data?.canViewProfit ? 13 : 12}
                        className="text-center py-10 text-gray-500"
                      >
                        No customers match the selected filters.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredCustomers.map((c, idx) => {
                      const meta = TIER_META[c.tier];
                      const targetUrl =
                        c.cohort === 'B2B'
                          ? `/customers/b2b/${c.id}`
                          : `/customers/b2c/${c.id}`;
                      return (
                        <TableRow
                          key={`${c.cohort}-${c.id}`}
                          onClick={() => router.push(targetUrl)}
                          className="cursor-pointer hover:bg-indigo-50/40 transition-colors"
                        >
                          <TableCell className="text-center font-semibold text-gray-500 tabular-nums">
                            {idx + 1}
                          </TableCell>
                          <TableCell>
                            <div className="font-semibold text-gray-900">{c.name}</div>
                            <div className="text-[10px] text-gray-500">
                              {c.phone}
                              {c.orderCount > 0 ? ` · ${c.orderCount} order${c.orderCount === 1 ? '' : 's'}` : ''}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={c.cohort === 'B2B' ? 'info' : 'success'} className="text-[10px] px-1.5 py-0.5">
                              {c.cohort}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-[10px] px-2 py-0.5 whitespace-nowrap ${meta.badgeClass}`}>
                              {meta.short}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-gray-900 tabular-nums w-6 text-right">
                                {c.score}
                              </span>
                              <div className="h-1.5 flex-1 rounded-full bg-gray-100 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${meta.barClass}`}
                                  style={{ width: `${Math.min(100, Math.max(0, c.score))}%` }}
                                />
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-medium text-gray-800 tabular-nums whitespace-nowrap">
                            {formatCurrency(c.totalOut)}
                          </TableCell>
                          <TableCell className="text-right font-medium text-emerald-700 tabular-nums whitespace-nowrap">
                            <div>{formatCurrency(c.totalIn)}</div>
                            {c.collectionRatio !== null && c.cohort === 'B2B' && (
                              <div className="text-[10px] text-gray-500">
                                {Math.round(c.collectionRatio * 100)}% coll.
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums whitespace-nowrap">
                            {c.receivables > 0 ? (
                              <span className="font-semibold text-red-600">
                                {formatCurrency(c.receivables)}
                              </span>
                            ) : c.advanceCredit > 0 ? (
                              <span className="text-emerald-600 text-[11px]">
                                Cr {formatCurrency(c.advanceCredit)}
                              </span>
                            ) : (
                              <span className="text-gray-400">Rs 0</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums whitespace-nowrap">
                            <div className="font-medium text-gray-900">{c.cylindersDelivered}</div>
                            {c.totalKgDelivered > 0 && (
                              <div className="text-[10px] text-gray-500">
                                {Math.round(c.totalKgDelivered).toLocaleString('en-PK')} kg
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums whitespace-nowrap">
                            <div className="font-medium text-gray-800">{c.cylindersReturned}</div>
                            {c.returnRatio !== null && c.cohort === 'B2B' && (
                              <div className="text-[10px] text-gray-500">
                                {Math.round(c.returnRatio * 100)}%
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums whitespace-nowrap">
                            <div className="font-medium text-gray-800">{c.holdings}</div>
                            {c.cohort === 'B2B' ? (
                              <div className="text-[10px] text-gray-500">
                                {c.holdings > 0
                                  ? c.cylinderTurnover !== null
                                    ? `${c.cylinderTurnover.toFixed(1)}× turn`
                                    : '—'
                                  : c.cylindersDelivered > 0
                                    ? 'All returned'
                                    : '—'}
                              </div>
                            ) : c.holdings > 0 ? (
                              <div className="text-[10px] text-gray-500">
                                {c.securityHeldAmount > 0
                                  ? `${formatCurrency(c.securityHeldAmount)} sec.`
                                  : 'Active holding'}
                              </div>
                            ) : c.securityReturnedCount > 0 ? (
                              <div className="text-[10px] text-amber-700 font-medium">
                                Security returned
                              </div>
                            ) : (
                              <div className="text-[10px] text-gray-500">
                                {c.cylindersDelivered > 0 ? 'Own cylinder' : '—'}
                              </div>
                            )}
                          </TableCell>
                          {data?.canViewProfit && (
                            <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                              <span
                                className={
                                  (c.realizedProfit ?? 0) >= 0 ? 'text-emerald-700' : 'text-red-600'
                                }
                              >
                                {formatCurrency(c.realizedProfit ?? 0)}
                              </span>
                            </TableCell>
                          )}
                          <TableCell>
                            <div className="flex flex-wrap gap-1 max-w-[260px]">
                              {c.signals.length === 0 ? (
                                <span className="text-gray-400">—</span>
                              ) : (
                                c.signals.map((sig, i) => {
                                  const isRiskPill =
                                    sig.startsWith('Overdue') ||
                                    sig.startsWith('Low collection') ||
                                    sig.includes('Over credit limit') ||
                                    sig.includes('30d+ idle');
                                  const isWarnPill =
                                    !isRiskPill &&
                                    (sig.includes('exited') ||
                                      sig.startsWith('Idle holder') ||
                                      sig.includes('7d+') ||
                                      sig.startsWith('Heavy discount'));
                                  const pillClass = isRiskPill
                                    ? 'bg-red-50 text-red-700 border border-red-200'
                                    : isWarnPill
                                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                      : 'bg-slate-100 text-slate-700';
                                  return (
                                    <span
                                      key={i}
                                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap ${pillClass}`}
                                    >
                                      {sig}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
                {filteredCustomers.length > 0 && (
                  <TableFooter>
                    <TableRow className="bg-slate-50 border-t-2 border-slate-200 font-bold text-gray-900">
                      <TableCell />
                      <TableCell colSpan={4}>
                        Total ({filteredCustomers.length} customer{filteredCustomers.length === 1 ? '' : 's'})
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {formatCurrency(filteredTotals.totalOut)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-emerald-700 whitespace-nowrap">
                        {formatCurrency(filteredTotals.totalIn)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-red-600 whitespace-nowrap">
                        {formatCurrency(filteredTotals.receivables)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        <div>{filteredTotals.delivered}</div>
                        <div className="text-[10px] font-normal text-gray-500">
                          {Math.round(filteredTotals.kg).toLocaleString('en-PK')} kg
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {filteredTotals.returned}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {filteredTotals.holdings}
                      </TableCell>
                      {data?.canViewProfit && (
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {formatCurrency(filteredTotals.profit)}
                        </TableCell>
                      )}
                      <TableCell />
                    </TableRow>
                  </TableFooter>
                )}
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

