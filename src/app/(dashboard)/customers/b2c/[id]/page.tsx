'use client';

import { useState, useEffect } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { B2CTransactionModal } from '@/components/B2CTransactionModal';
import { getCylinderTypeDisplayName, getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { buildCylinderVariantKey, parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import {
  ArrowLeftIcon,
  HomeIcon,
  MapPinIcon,
  PhoneIcon,
  EnvelopeIcon,
  PlusIcon,
  CalendarIcon,
  EyeIcon,
  FunnelIcon,
  XMarkIcon,
  DocumentArrowDownIcon,
  CurrencyDollarIcon,
  ArrowPathIcon,
  ShareIcon,
  LockClosedIcon,
  TrashIcon,
  ExclamationTriangleIcon,
  EllipsisVerticalIcon
} from '@heroicons/react/24/outline';
import { sharePdfFromUrl, downloadPdfBlob } from '@/lib/sharePdf';
import {
  canUndoTransaction,
  transactionUndoWindowRemainingMs,
  formatTransactionUndoWindowRemaining,
  TRANSACTION_UNDO_WINDOW_MESSAGE,
} from '@/lib/transaction-undo-window';
import { UndoTransactionModal } from '@/components/customers/UndoTransactionModal';
import { CustomerDetailSkeleton } from '@/components/skeletons';

function b2cDetailHoldingKey(h: { cylinderType: string; cylinderVariantKey?: string | null }) {
  if (h.cylinderVariantKey?.trim()) return h.cylinderVariantKey.trim();
  return buildCylinderVariantKey({
    cylinderType: h.cylinderType,
    typeName: null,
    capacity: getCapacityFromTypeString(h.cylinderType),
  });
}

// Interfaces based on API response
interface B2CCustomer {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  address: string;
  houseNumber: string | null;
  sector: string | null;
  street: string | null;
  phase: string | null;
  area: string | null;
  city: string;
  totalProfit: number;
  isActive: boolean;
  createdAt: string;
  marginCategory?: {
    id: string;
    name: string;
    marginPerKg: number;
  };
  cylinderHoldings: {
    id: string;
    cylinderType: string;
    cylinderVariantKey?: string | null;
    quantity: number;
    securityAmount: number;
    issueDate: string;
    isReturned: boolean;
    initialGasPending?: number;
  }[];
}

interface B2CTransaction {
  id: string;
  billSno: string;
  date: string;
  time: string;
  totalAmount: number; // For B2C, usually assumes fully paid
  paidAmount?: number;
  deliveryCharges: number;
  finalAmount: number;
  discountAmount?: number | null;
  actualProfit: number;
  paymentMethod: string;
  notes?: string;
  paymentReference?: string;
  gasItems: {
    cylinderType: string;
    cylinderVariantKey?: string | null;
    quantity: number;
    pricePerItem: number;
    totalPrice: number;
  }[];
  securityItems: {
    cylinderType: string;
    cylinderVariantKey?: string | null;
    quantity: number;
    pricePerItem: number;
    totalPrice: number;
    isReturn: boolean;
  }[];
  accessoryItems: {
    productName: string;
    quantity: number;
    pricePerItem: number;
    totalPrice: number;
  }[];
  voided: boolean;
  voidReason?: string;
  createdAt?: string;
}

interface CustomerLedgerResponse {
  customer: B2CCustomer;
  transactions: B2CTransaction[];
  summary: {
    netBalance: number;
    totalTransactions: number;
    totalIn: number;
    totalOut: number;
    totalProfit: number;
    totalSecurityHeld: number;
    cylinderHoldingsCount: number;
  };
  pagination: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

export default function B2CCustomerDetailPage() {
  const router = useRouter();
  const params = useParams();
  const customerId = params.id as string;
  const { data: session } = useSession();

  const [customer, setCustomer] = useState<B2CCustomer | null>(null);
  const [transactions, setTransactions] = useState<B2CTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<CustomerLedgerResponse['summary'] | null>(null);

  const [pagination, setPagination] = useState({
    page: 1,
    limit: 20,
    total: 0,
    pages: 0
  });

  // Date filter states
  const [dateFilter, setDateFilter] = useState({
    startDate: '',
    endDate: ''
  });
  const [showDateFilter, setShowDateFilter] = useState(false);

  // Report states
  const [reportDateFilter, setReportDateFilter] = useState({
    startDate: '',
    endDate: ''
  });
  const [showReportDateFilter, setShowReportDateFilter] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState(false);
  const [sharingReport, setSharingReport] = useState(false);
  const [sharingTransaction, setSharingTransaction] = useState(false);

  // Transaction modal state
  const [showTransactionModal, setShowTransactionModal] = useState(false);

  // Transaction detail modal states
  const [selectedTransaction, setSelectedTransaction] = useState<B2CTransaction | null>(null);
  const [showTransactionDetail, setShowTransactionDetail] = useState(false);
  const [loadingTransaction, setLoadingTransaction] = useState(false);
  const [undoingTransaction, setUndoingTransaction] = useState(false);
  const [showUndoModal, setShowUndoModal] = useState(false);
  const [undoReason, setUndoReason] = useState('');
  const [undoError, setUndoError] = useState<string | null>(null);
  // Ticks so the undo button locks on screen when the 24h window closes.
  const [now, setNow] = useState(() => Date.now());

  // Dynamic cylinder types (cache)
  const [inventoryCylinderTypes, setInventoryCylinderTypes] = useState<any[]>([]);

  // Clear customer test records (SUPER_ADMIN only)
  const [showClearRecordsModal, setShowClearRecordsModal] = useState(false);
  const [clearRecordsReason, setClearRecordsReason] = useState('');
  const [confirmCustomerNameInput, setConfirmCustomerNameInput] = useState('');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [clearingRecords, setClearingRecords] = useState(false);
  const [clearRecordsError, setClearRecordsError] = useState<string | null>(null);

  const handleConfirmUndoTransaction = async () => {
    if (!selectedTransaction) return;
    const reason = undoReason.trim();
    if (!reason) {
      setUndoError('Please provide a reason for undoing this transaction.');
      return;
    }

    setUndoingTransaction(true);
    setUndoError(null);
    try {
      const res = await fetch(`/api/customers/b2c/transactions/${selectedTransaction.id}/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to undo transaction');
      }

      setShowUndoModal(false);
      setUndoReason('');
      setUndoError(null);
      setShowTransactionDetail(false);
      setSelectedTransaction(null);
      await fetchCustomerLedger();
    } catch (e) {
      setUndoError(e instanceof Error ? e.message : 'Failed to undo transaction');
    } finally {
      setUndoingTransaction(false);
    }
  };

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (customerId) {
      fetchCustomerLedger();
    }
  }, [customerId, pagination.page, dateFilter.startDate, dateFilter.endDate]);

  useEffect(() => {
    fetchCylinderTypes();
  }, []);

  // Close date filter when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (showDateFilter && !target.closest('.date-filter-container')) {
        setShowDateFilter(false);
      }
      if (showReportDateFilter && !target.closest('.report-date-filter-container')) {
        setShowReportDateFilter(false);
      }
    };

    if (showDateFilter || showReportDateFilter) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showDateFilter, showReportDateFilter]);

  const fetchCustomerLedger = async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams({
        page: pagination.page.toString(),
        limit: pagination.limit.toString()
      });

      if (dateFilter.startDate) params.append('startDate', dateFilter.startDate);
      if (dateFilter.endDate) params.append('endDate', dateFilter.endDate);

      const response = await fetch(`/api/customers/b2c/${customerId}/ledger?${params.toString()}`);

      if (!response.ok) {
        throw new Error('Failed to fetch customer ledger');
      }

      const data: CustomerLedgerResponse = await response.json();
      setCustomer(data.customer);
      setTransactions(data.transactions);
      setSummary(data.summary);
      setPagination(data.pagination);

    } catch (err) {
      console.error('Error fetching ledger:', err);
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setLoading(false);
    }
  };

  const fetchCylinderTypes = async () => {
    try {
      const response = await fetch('/api/inventory/cylinder-types');
      if (response.ok) {
        const data = await response.json();
        if (data.success && data.types) {
          setInventoryCylinderTypes(data.types);
        }
      }
    } catch (error) {
      console.error('Error fetching cylinder types:', error);
    }
  };

  const handleTransactionCreated = () => {
    setShowTransactionModal(false);
    fetchCustomerLedger();
  };

  const handleDownloadReport = async () => {
    if (!customer) return;

    setDownloadingReport(true);
    try {
      const params = new URLSearchParams();
      if (reportDateFilter.startDate) params.append('startDate', reportDateFilter.startDate);
      if (reportDateFilter.endDate) params.append('endDate', reportDateFilter.endDate);

      const response = await fetch(`/api/customers/b2c/${customerId}/report?${params.toString()}`);

      if (!response.ok) {
        throw new Error('Failed to generate report');
      }

      const blob = await response.blob();
      await downloadPdfBlob(blob, `B2C-Transaction-Report-${customer.name}-${new Date().toISOString().split('T')[0]}.pdf`);

      setShowReportDateFilter(false);
    } catch (error) {
      console.error('Error downloading report:', error);
      alert('Failed to download transaction report. Please try again.');
    } finally {
      setDownloadingReport(false);
    }
  };

  // Shares the same date-range report PDF via the native share sheet
  // (WhatsApp, Email, ...). Falls back to downloading on unsupported browsers.
  const handleShareReport = async () => {
    if (!customer) return;

    setSharingReport(true);
    try {
      const params = new URLSearchParams();
      if (reportDateFilter.startDate) params.append('startDate', reportDateFilter.startDate);
      if (reportDateFilter.endDate) params.append('endDate', reportDateFilter.endDate);

      const result = await sharePdfFromUrl({
        url: `/api/customers/b2c/${customerId}/report?${params.toString()}`,
        fileName: `B2C-Transaction-Report-${customer.name}-${new Date().toISOString().split('T')[0]}.pdf`,
        title: `Transaction Report - ${customer.name}`,
        text: `Transaction report for ${customer.name}`
      });

      if (result === 'shared' || result === 'downloaded') {
        setShowReportDateFilter(false);
      }
    } catch (error) {
      console.error('Error sharing report:', error);
      alert('Failed to share transaction report. Please try again.');
    } finally {
      setSharingReport(false);
    }
  };

  const handleShareTransaction = async () => {
    if (!selectedTransaction) return;

    setSharingTransaction(true);
    try {
      await sharePdfFromUrl({
        url: `/api/customers/b2c/transactions/${selectedTransaction.id}/report`,
        fileName: `Transaction-${selectedTransaction.billSno}.pdf`,
        title: `Transaction ${selectedTransaction.billSno}`,
        text: `Transaction receipt ${selectedTransaction.billSno}${customer ? ` - ${customer.name}` : ''}`
      });
    } catch (error) {
      console.error('Error sharing transaction:', error);
      alert('Failed to share transaction report. Please try again.');
    } finally {
      setSharingTransaction(false);
    }
  };

  // Helpers
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-PK', {
      style: 'currency',
      currency: 'PKR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };

  const formatDate = (dateString: string) => new Date(dateString).toLocaleDateString('en-PK');
  const formatTime = (timeString: string) => new Date(timeString).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit' });

  const getCylinderTypeDisplay = (type: string | null, variantKey?: string | null) => {
    if (!type) return 'N/A';
    const vk = variantKey?.trim();
    if (vk) {
      const byKey = inventoryCylinderTypes.find((t: any) => t.variantKey === vk);
      if (byKey?.label) return byKey.label;
      const parsed = parseCylinderVariantKey(vk);
      if (parsed?.normalizedTypeNameLower && parsed.normalizedTypeNameLower !== 'null') {
        const cap = parsed.capacity != null ? ` (${parsed.capacity}kg)` : '';
        return `${parsed.normalizedTypeNameLower.replace(/\b\w/g, (c) => c.toUpperCase())}${cap}`;
      }
    }
    if (inventoryCylinderTypes.length > 0) {
      const dynamicType = inventoryCylinderTypes.find(t => t.cylinderType === type);
      if (dynamicType) return dynamicType.label;
    }
    return getCylinderTypeDisplayName(type);
  };

  const formatHoldingVariantLabel = (variantKey: string) => {
    const byKey = inventoryCylinderTypes.find((t: any) => t.variantKey === variantKey);
    if (byKey?.label) return byKey.label;
    const parsed = parseCylinderVariantKey(variantKey);
    if (parsed?.cylinderType) {
      return getCylinderTypeDisplay(parsed.cylinderType, variantKey);
    }
    return getCylinderTypeDisplayName(variantKey);
  };

  const formatAddress = (c: B2CCustomer) => {
    const parts = [];
    if (c.houseNumber) parts.push(`H.No: ${c.houseNumber}`);
    if (c.sector) parts.push(`Sector: ${c.sector}`);
    if (c.street) parts.push(`St: ${c.street}`);
    if (c.phase) parts.push(`Ph: ${c.phase}`);
    if (c.area) parts.push(c.area);
    return parts.join(', ') || c.address;
  };

  const handleClearCustomerRecords = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer?.name || confirmCustomerNameInput.trim().toLowerCase() !== customer.name.trim().toLowerCase()) {
      setClearRecordsError(`Please type the exact customer name "${customer?.name}" to confirm.`);
      return;
    }

    if (!clearRecordsReason || clearRecordsReason.trim().length < 5) {
      setClearRecordsError('Please provide a valid reason (minimum 5 characters).');
      return;
    }

    setClearingRecords(true);
    setClearRecordsError(null);

    try {
      const response = await fetch(`/api/customers/b2c/${customerId}/clear-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: clearRecordsReason.trim() }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to clear customer records');
      }

      setShowClearRecordsModal(false);
      setClearRecordsReason('');
      setConfirmCustomerNameInput('');
      await fetchCustomerLedger();

      alert('All customer records cleared successfully. Total profit reset to 0 and cylinder holdings returned to inventory as EMPTY.');
    } catch (err) {
      setClearRecordsError(err instanceof Error ? err.message : 'Failed to clear customer records');
    } finally {
      setClearingRecords(false);
    }
  };

  const isDeliveryGuy = session?.user?.role === 'DELIVERY_GUY';

  if (loading && !customer) {
    return (
      <div className="space-y-6 max-w-7xl mx-auto p-4 sm:p-6 lg:p-8">
        <CustomerDetailSkeleton />
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50">
        <div className="text-center">
          <p className="text-gray-600 font-medium">Customer not found</p>
          <Button onClick={() => router.push('/customers/b2c')} className="mt-4 h-9 w-9 p-0" aria-label="Back">
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center space-x-4">
        <Button
          variant="outline"
          size="sm"
          onClick={() => router.push('/customers/b2c')}
          className="flex items-center justify-center h-9 w-9 p-0 shrink-0"
          aria-label="Back"
        >
          <ArrowLeftIcon className="w-4 h-4" />
        </Button>
        <div className="flex-1">
          <h1 className="text-3xl font-bold text-gray-900 flex items-center">
            <HomeIcon className="w-8 h-8 mr-3 text-green-600" />
            {customer.name}
          </h1>
          <p className="mt-2 text-gray-600 font-medium">
            Customer Profile & Transaction History
          </p>
        </div>
      </div>

      {/* Error Display */}
      {error && (
        <Card className="border-0 shadow-sm bg-red-50 border-red-200">
          <CardContent className="p-4">
            <div className="flex items-center space-x-3">
              <div className="w-5 h-5 bg-red-500 rounded-full flex items-center justify-center">
                <span className="text-white text-xs font-bold">!</span>
              </div>
              <p className="text-red-700 font-medium">{error}</p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Customer Info & Summary Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Customer Information (Left) */}
        <Card className="lg:col-span-2 border-0 shadow-sm bg-white/80 backdrop-blur-sm">
          <CardHeader className="py-3 px-4 pb-0">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base font-semibold text-gray-900">Customer Information</CardTitle>
              {session?.user?.role === 'SUPER_ADMIN' && (
                <div className="relative">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowMoreMenu(!showMoreMenu)}
                    className="text-xs h-7 w-7 p-0 flex items-center justify-center text-gray-500 hover:text-gray-900 border-gray-200"
                    title="More Options"
                  >
                    <EllipsisVerticalIcon className="w-4 h-4" />
                  </Button>

                  {showMoreMenu && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setShowMoreMenu(false)}
                      />
                      <div className="absolute right-0 top-full mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-100 py-1 z-30 animate-in fade-in zoom-in-95 duration-100">
                        <div className="px-3 py-1.5 border-b border-gray-100">
                          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Advanced Actions</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setClearRecordsReason('');
                            setConfirmCustomerNameInput('');
                            setClearRecordsError(null);
                            setShowClearRecordsModal(true);
                          }}
                          className="w-full text-left px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 flex items-center gap-2 transition-colors"
                        >
                          <TrashIcon className="w-3.5 h-3.5 text-red-500" />
                          Clear All Records...
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2">
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Phone Number</p>
                <p className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                  <PhoneIcon className="w-3.5 h-3.5 text-gray-400" /> {customer.phone}
                </p>
              </div>
              {customer.email && (
                <div className="space-y-0.5">
                  <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Email Address</p>
                  <p className="text-sm font-bold text-gray-900 flex items-center gap-1.5">
                    <EnvelopeIcon className="w-3.5 h-3.5 text-gray-400" /> {customer.email}
                  </p>
                </div>
              )}
              <div className="md:col-span-2 space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Operational Address</p>
                <div className="flex items-start gap-1.5">
                  <MapPinIcon className="w-3.5 h-3.5 text-gray-400 mt-0.5" />
                  <div>
                    <p className="text-sm font-bold text-gray-900">{formatAddress(customer)}</p>
                    <p className="text-[11px] font-medium text-gray-500">{customer.city}</p>
                  </div>
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Status</p>
                <Badge variant={customer.isActive ? 'success' : 'destructive'} className="h-4.5 px-1.5 text-[10px] font-bold uppercase tracking-wider">
                  {customer.isActive ? 'Active' : 'Inactive'}
                </Badge>
              </div>
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Margin Strategy</p>
                <p className="text-sm font-bold text-gray-900">
                  {customer.marginCategory ? customer.marginCategory.name : 'All Homes'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Account Summary (Right) */}
        <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm h-full">
          <CardHeader className="py-3 px-4 pb-0">
            <CardTitle className="text-base font-semibold text-gray-900">Account Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 p-4">

            {/* Total Transactions (Replaces Net Balance) */}
            <div className="text-center py-1">
              <p className="text-xs font-medium text-gray-500">Total Transactions</p>
              <div className="flex flex-col items-center justify-center">
                <p className="text-3xl font-bold flex items-center justify-center text-indigo-600">
                  {summary?.totalTransactions || 0}
                </p>
                <p className="text-[10px] text-gray-500">
                  Lifetime Activity
                </p>
              </div>
            </div>

            {/* Financial Stats */}
            {summary && (
              <div className="space-y-2 pt-3 border-t border-gray-100">
                <div className="flex justify-between items-center">
                  <span className="text-xs font-medium text-gray-600">Total Sales</span>
                  <span className="text-sm font-bold text-gray-800">
                    {formatCurrency(summary.totalOut)}
                  </span>
                </div>
                {session?.user?.role === 'SUPER_ADMIN' && (
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-medium text-green-600">Total Profit</span>
                    <span className="text-sm font-bold text-green-600">
                      {formatCurrency(summary.totalProfit)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Security Holdings */}
            <div className="pt-2 border-t border-gray-100">
              <p className="text-xs font-medium text-gray-500 mb-2">Security Holdings</p>
              {customer?.cylinderHoldings && customer.cylinderHoldings.filter(h => !h.isReturned).length > 0 ? (
                <div className="space-y-1.5">
                  {Object.entries(
                    customer.cylinderHoldings
                      .filter(h => !h.isReturned)
                      .reduce((acc, h) => {
                        const key = b2cDetailHoldingKey(h);
                        if (!acc[key]) {
                          acc[key] = { quantity: 0, amount: 0 };
                        }
                        acc[key].quantity += h.quantity;
                        acc[key].amount += (Number(h.securityAmount) * h.quantity);
                        return acc;
                      }, {} as Record<string, { quantity: number; amount: number }>)
                  ).map(([variantKey, data]) => (
                    <div key={variantKey} className="flex justify-between items-center">
                      <span className="text-xs text-blue-700 font-medium">
                        {formatHoldingVariantLabel(variantKey)} <span className="text-[10px] text-blue-500">x{data.quantity}</span>
                      </span>
                      <span className="text-xs font-bold text-blue-800">
                        {formatCurrency(data.amount)}
                      </span>
                    </div>
                  ))}
                  <div className="flex justify-between items-center pt-1 mt-1 border-t border-dashed border-gray-200">
                    <span className="text-[10px] font-semibold text-gray-500">Total</span>
                    <span className="text-xs font-bold text-gray-700">
                      {formatCurrency(summary?.totalSecurityHeld || 0)}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-gray-500">No active security items</div>
              )}
            </div>

            {/* New Transaction Button */}
            <div
              className="space-y-2 pt-1"
              title={isDeliveryGuy ? 'Delivery staff can view customers but cannot record transactions' : undefined}
            >
              <Button
                size="sm"
                disabled={isDeliveryGuy}
                onClick={() => setShowTransactionModal(true)}
                className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md h-9"
              >
                <PlusIcon className="w-4 h-4 mr-2" />
                New Transaction
              </Button>
              {isDeliveryGuy && (
                <p className="text-[10px] text-gray-500 text-center">
                  Delivery staff can view this customer but cannot record transactions
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Transaction Ledger Table */}
      <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg font-semibold text-gray-900">Transaction Ledger</CardTitle>
              <CardDescription className="text-gray-600 font-medium">
                Complete transaction history
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              {/* Date Filter */}
              <div className="relative date-filter-container">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowDateFilter(!showDateFilter)}
                  className="flex items-center gap-2 bg-white hover:bg-gray-50 border-gray-300 h-9"
                >
                  <FunnelIcon className="w-4 h-4" />
                  <span className="hidden sm:inline">Filter</span>
                  {(dateFilter.startDate || dateFilter.endDate) && (
                    <span className="ml-1 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full text-xs font-semibold">
                      {(dateFilter.startDate && dateFilter.endDate) ? '2' : '1'}
                    </span>
                  )}
                </Button>
                {showDateFilter && (
                  <div className="absolute right-0 top-full mt-2 w-80 bg-white border border-gray-200 rounded-lg shadow-lg z-50 p-4 date-filter-container">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                        <CalendarIcon className="w-4 h-4" /> Filter by Date Range
                      </h3>
                      <button onClick={() => setShowDateFilter(false)}><XMarkIcon className="w-5 h-5 text-gray-400 hover:text-gray-600" /></button>
                    </div>
                    <div className="space-y-3">
                      <div><label className="block text-xs font-medium text-gray-700 mb-1">Start Date</label><Input type="date" value={dateFilter.startDate} onChange={(e) => setDateFilter({ ...dateFilter, startDate: e.target.value })} className="text-sm" /></div>
                      <div><label className="block text-xs font-medium text-gray-700 mb-1">End Date</label><Input type="date" value={dateFilter.endDate} onChange={(e) => setDateFilter({ ...dateFilter, endDate: e.target.value })} className="text-sm" /></div>
                      <div className="flex gap-2 pt-2 border-t"><Button variant="outline" size="sm" onClick={() => setDateFilter({ startDate: '', endDate: '' })} className="flex-1 text-xs">Clear</Button><Button size="sm" onClick={() => setShowDateFilter(false)} className="flex-1 text-xs">Apply</Button></div>
                    </div>
                  </div>
                )}
              </div>

              {/* Report Button */}
              <div className="relative report-date-filter-container">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowReportDateFilter(!showReportDateFilter)}
                  disabled={downloadingReport}
                  className="flex items-center gap-2 bg-white hover:bg-gray-50 border-gray-300 h-9"
                >
                  <DocumentArrowDownIcon className="w-4 h-4" />
                  <span className="hidden sm:inline">Trans Report</span>
                  {downloadingReport && <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-gray-600 ml-1"></div>}
                </Button>
                {showReportDateFilter && (
                  <div className="absolute right-0 top-full mt-2 w-80 bg-white border border-gray-200 rounded-lg shadow-lg z-50 p-4 report-date-filter-container">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2"><CalendarIcon className="w-4 h-4" /> Report Range</h3>
                      <button onClick={() => setShowReportDateFilter(false)}><XMarkIcon className="w-5 h-5 text-gray-400 hover:text-gray-600" /></button>
                    </div>
                    <div className="space-y-3">
                      <div><label className="block text-xs font-medium text-gray-700 mb-1">Start Date</label><Input type="date" value={reportDateFilter.startDate} onChange={(e) => setReportDateFilter({ ...reportDateFilter, startDate: e.target.value })} className="text-sm" /></div>
                      <div><label className="block text-xs font-medium text-gray-700 mb-1">End Date</label><Input type="date" value={reportDateFilter.endDate} onChange={(e) => setReportDateFilter({ ...reportDateFilter, endDate: e.target.value })} className="text-sm" /></div>
                      <div className="flex gap-2 pt-2 border-t">
                        <Button variant="outline" size="sm" onClick={() => setReportDateFilter({ startDate: '', endDate: '' })} className="flex-1 text-xs">Clear</Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleShareReport}
                          disabled={sharingReport || downloadingReport}
                          className="px-3 text-xs"
                          title="Share report PDF (WhatsApp, Email, ...)"
                        >
                          {sharingReport ? (
                            <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-gray-600"></div>
                          ) : (
                            <ShareIcon className="w-4 h-4" />
                          )}
                        </Button>
                        <Button size="sm" onClick={handleDownloadReport} disabled={downloadingReport || sharingReport} className="flex-1 text-xs">Download</Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Date / Time</th>
                  <th className="px-6 py-3 text-center text-xs font-semibold text-gray-600 uppercase tracking-wider">Bill No / Ref</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Transaction Type</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Details</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Amount</th>
                  {session?.user?.role === 'SUPER_ADMIN' && (
                    <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Profit</th>
                  )}
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {transactions.map((tx) => {
                  // Infer detailed transaction type
                  const hasGasSale = tx.gasItems.length > 0;
                  const hasAccessorySale = tx.accessoryItems.length > 0;
                  const hasDeposit = tx.securityItems.some(s => !s.isReturn);
                  const hasReturn = tx.securityItems.some(s => s.isReturn);

                  const parts = [];
                  if (hasGasSale || hasAccessorySale) parts.push('Sale');
                  if (hasDeposit) parts.push('Deposit');
                  if (hasReturn) parts.push('Return');

                  return (
                    <tr key={tx.id} className={tx.voided ? 'opacity-50' : ''}>
                      <td className="px-6 py-4 whitespace-nowrap" suppressHydrationWarning>
                        <div className="text-sm font-medium text-gray-900">{formatDate(tx.date)}</div>
                        <div className="text-xs text-gray-500 mt-0.5">{formatTime(tx.time)}</div>
                      </td>
                        <td className="px-6 py-4 whitespace-nowrap text-center">
                          <div className="text-sm font-mono text-gray-500">{tx.billSno}</div>
                          {(() => {
                            const displayRef = (tx.notes || tx.paymentReference || '').trim();
                            return displayRef ? (
                              <div
                                className="text-xs font-medium text-gray-900 mt-0.5 max-w-[140px] mx-auto truncate"
                                title={displayRef}
                              >
                                {displayRef}
                              </div>
                            ) : null;
                          })()}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex gap-1 flex-wrap">
                            {tx.voided ? (
                              <Badge variant="destructive">VOIDED</Badge>
                            ) : (
                              parts.map((type, idx) => {
                                let variant = 'default';
                                if (type === 'Sale') variant = 'success';
                                else if (type === 'Deposit') variant = 'info';
                                else if (type === 'Return') variant = 'warning';

                                return (
                                  <Badge key={idx} variant={variant as any}>
                                    {type}
                                  </Badge>
                                );
                              })
                            )}
                            {!tx.voided && parts.length === 0 && (
                              <Badge variant="secondary">Transaction</Badge>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-700">
                          <div className="max-w-xs space-y-1">
                            {/* Sold Section (Gas + Accessories) */}
                            {(tx.gasItems.length > 0 || tx.accessoryItems.length > 0) && (
                              <div>
                                <span className="text-xs font-semibold text-green-700 bg-green-50 px-1 rounded mr-1">Sold:</span>
                                <span className="text-xs text-gray-700">
                                  {[
                                    ...tx.gasItems.map(item => `${getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey)} x${item.quantity}`),
                                    ...tx.accessoryItems.map(item => `${item.productName} x${item.quantity}`)
                                  ].join(', ')}
                                </span>
                              </div>
                            )}

                            {/* Returned Section (Security Returns) */}
                            {tx.securityItems.some(s => s.isReturn) && (
                              <div>
                                <span className="text-xs font-semibold text-orange-700 bg-orange-50 px-1 rounded mr-1">Returned:</span>
                                <span className="text-xs text-gray-700">
                                  {tx.securityItems
                                    .filter(s => s.isReturn)
                                    .map(item => `${getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey)} x${item.quantity}`)
                                    .join(', ')}
                                </span>
                              </div>
                            )}

                            {/* Deposit Section (Security Taken) */}
                            {tx.securityItems.some(s => !s.isReturn) && (
                              <div>
                                <span className="text-xs font-semibold text-blue-700 bg-blue-50 px-1 rounded mr-1">Deposit:</span>
                                <span className="text-xs text-gray-700">
                                  {tx.securityItems
                                    .filter(s => !s.isReturn)
                                    .map(item => `${getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey)} x${item.quantity}`)
                                    .join(', ')}
                                </span>
                              </div>
                            )}

                            {/* Delivery Charges */}
                            {tx.deliveryCharges > 0 && (
                              <div className="text-xs text-gray-500 italic mt-1">
                                Delivery: {formatCurrency(tx.deliveryCharges)}
                              </div>
                            )}
                            {Number(tx.discountAmount) > 0 && (
                              <div className="text-xs font-medium text-emerald-700 mt-1">
                                Discount {formatCurrency(Number(tx.discountAmount))}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-gray-900">
                          {hasReturn && !hasGasSale && !hasAccessorySale && !hasDeposit ? (
                            <span className="text-orange-600 font-bold">
                              -{formatCurrency(tx.finalAmount)}
                            </span>
                          ) : (
                            formatCurrency(tx.finalAmount)
                          )}
                          <div className="text-xs font-normal text-green-600 mt-1">{tx.paymentMethod}</div>
                        </td>
                        {session?.user?.role === 'SUPER_ADMIN' && (
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-green-600">
                            {/* Show profit for this transaction if available */}
                            {tx.actualProfit > 0 ? formatCurrency(tx.actualProfit) : '-'}
                          </td>
                        )}
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setSelectedTransaction(tx);
                              setShowTransactionDetail(true);
                            }}
                          >
                            <EyeIcon className="w-4 h-4" />
                          </Button>
                        </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {pagination.pages > 1 && (
            <div className="flex items-center justify-between mt-6">
              <p className="text-sm text-gray-700">
                Showing {((pagination.page - 1) * pagination.limit) + 1} to {Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total}
              </p>
              <div className="flex space-x-2">
                <Button variant="outline" size="sm" disabled={pagination.page === 1} onClick={() => setPagination(p => ({ ...p, page: p.page - 1 }))}>Previous</Button>
                <Button variant="outline" size="sm" disabled={pagination.page === pagination.pages} onClick={() => setPagination(p => ({ ...p, page: p.page + 1 }))}>Next</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* New Transaction Modal */}
      {showTransactionModal && (
        <B2CTransactionModal
          customerId={customer.id}
          customerName={customer.name}
          customer={customer}
          onClose={() => setShowTransactionModal(false)}
          onSuccess={handleTransactionCreated}
        />
      )}

      {/* Transaction Detail Modal */}
      {showTransactionDetail && selectedTransaction && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl bg-white shadow-2xl border border-gray-200 overflow-hidden">
            {/* Compact Fixed Header — on mobile the actions stack above the title */}
            <div className="px-4 py-2.5 border-b border-gray-200 bg-slate-50/70 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between shrink-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm sm:text-base font-semibold text-gray-900">Transaction Details - {selectedTransaction.billSno}</h3>
                {selectedTransaction.voided && <span className="text-red-600 font-bold bg-red-50 text-[10px] px-1.5 py-0.5 rounded border border-red-200/70">VOIDED</span>}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2.5 text-xs"
                  onClick={async () => {
                    try {
                      const response = await fetch(`/api/customers/b2c/transactions/${selectedTransaction.id}/report`);
                      if (response.ok) {
                        const blob = await response.blob();
                        await downloadPdfBlob(blob, `Transaction-${selectedTransaction.billSno}.pdf`);
                      } else {
                        alert('Failed to download receipt');
                      }
                    } catch (err) { console.error(err); alert('Error downloading'); }
                  }}
                >
                  <DocumentArrowDownIcon className="w-3.5 h-3.5 mr-1" /> Receipt
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2.5 text-xs"
                  onClick={handleShareTransaction}
                  disabled={sharingTransaction}
                  title="Share transaction PDF (WhatsApp, Email, ...)"
                >
                  {sharingTransaction ? (
                    <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-gray-600"></div>
                  ) : (
                    <ShareIcon className="w-3.5 h-3.5" />
                  )}
                </Button>

                {!selectedTransaction.voided && (() => {
                  const createdAt = selectedTransaction.createdAt || selectedTransaction.date;
                  const userRole = session?.user?.role;
                  const undoAllowed = canUndoTransaction(createdAt, {
                    now,
                    role: userRole,
                  });
                  if (!undoAllowed) {
                    return (
                      <span
                        title={TRANSACTION_UNDO_WINDOW_MESSAGE}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400 border border-gray-200 rounded-lg bg-gray-50"
                      >
                        <LockClosedIcon className="w-3.5 h-3.5" />
                        Undo Locked
                      </span>
                    );
                  }
                  const countdown =
                    userRole === 'SUPER_ADMIN'
                      ? ''
                      : formatTransactionUndoWindowRemaining(
                        transactionUndoWindowRemainingMs(createdAt, now)
                      );
                  return (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={undoingTransaction}
                      title={countdown || undefined}
                      className="h-8 px-2.5 text-xs hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                      onClick={() => {
                        setUndoReason('');
                        setUndoError(null);
                        setShowUndoModal(true);
                      }}
                    >
                      <ArrowPathIcon className="w-3.5 h-3.5 mr-1" /> {undoingTransaction ? 'Voiding...' : 'Inverse/Void'}
                    </Button>
                  );
                })()}
                {selectedTransaction.voided && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-red-400 border border-red-100 rounded-lg bg-red-50">
                    Already Voided
                  </span>
                )}

                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setShowTransactionDetail(false)}>
                  <XMarkIcon className="w-4 h-4" />
                </Button>
              </div>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto">
              {/* Compact Info Grid */}
              <div className="rounded-lg border border-gray-200 bg-slate-50/60 p-3 space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
                  <div className="col-span-2">
                    <p className="text-[11px] font-medium text-gray-500">Transaction Type</p>
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      {(selectedTransaction.gasItems.length > 0 || selectedTransaction.accessoryItems.length > 0) && (
                        <Badge variant="success" className="text-[10px] px-1.5 py-0.5">SALE</Badge>
                      )}
                      {selectedTransaction.securityItems.some(item => !item.isReturn) && (
                        <Badge variant="info" className="text-[10px] px-1.5 py-0.5">SECURITY DEPOSIT</Badge>
                      )}
                      {selectedTransaction.securityItems.some(item => item.isReturn) && (
                        <Badge variant="warning" className="text-[10px] px-1.5 py-0.5">SECURITY RETURN</Badge>
                      )}
                      {selectedTransaction.gasItems.length === 0 &&
                        selectedTransaction.accessoryItems.length === 0 &&
                        selectedTransaction.securityItems.length === 0 && (
                          <Badge variant="secondary" className="text-[10px] px-1.5 py-0.5">TRANSACTION</Badge>
                        )}
                    </div>
                  </div>

                  <div>
                    <p className="text-[11px] font-medium text-gray-500">Date</p>
                    <p className="text-xs font-semibold text-gray-900">{formatDate(selectedTransaction.date)}</p>
                  </div>

                  <div>
                    <p className="text-[11px] font-medium text-gray-500">Time</p>
                    <p className="text-xs font-semibold text-gray-900">{formatTime(selectedTransaction.time)}</p>
                  </div>

                  <div>
                    <p className="text-[11px] font-medium text-gray-500">Total Amount</p>
                    <p className="text-xs font-semibold text-gray-900">{formatCurrency(selectedTransaction.finalAmount)}</p>
                  </div>

                  <div>
                    <p className="text-[11px] font-medium text-gray-500">Payment Method</p>
                    <p className="text-xs font-semibold text-gray-900">
                      {selectedTransaction.paymentMethod ? selectedTransaction.paymentMethod.replace(/_/g, ' ') : '-'}
                    </p>
                  </div>
                </div>

                {selectedTransaction.notes && (
                  <div className="pt-2 border-t border-gray-200/80">
                    <p className="text-[11px] font-medium text-gray-500">Reference</p>
                    <p className="text-xs font-semibold text-gray-900">{selectedTransaction.notes}</p>
                  </div>
                )}
              </div>

              {/* Transaction Items */}
              <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                <div className="px-3 py-2 border-b border-gray-100 bg-slate-50/50">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-700">Transaction Items</h4>
                </div>
                <div className="p-3">
                  {/* Items Table - Grouped by Category */}
                  <div className="space-y-3">
                    {/* Sold Items Table */}
                    {(selectedTransaction.gasItems.length > 0 || selectedTransaction.accessoryItems.length > 0) && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <Badge variant="success" className="text-[10px] px-1.5 py-0.5">SOLD</Badge>
                          <span className="text-xs font-medium text-gray-700">
                            {selectedTransaction.gasItems.length + selectedTransaction.accessoryItems.length} item(s)
                          </span>
                        </div>
                        <div className="overflow-x-auto border border-green-200 rounded-md">
                          <table className="w-full border-collapse">
                            <thead>
                              <tr className="bg-green-50">
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-green-700 uppercase">Item</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-green-700 uppercase">Qty</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-green-700 uppercase">Price/Unit</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-green-700 uppercase">Total</th>
                              </tr>
                            </thead>
                            <tbody>
                              {/* Combine gas and accessory items for display */}
                              {[
                                ...selectedTransaction.gasItems.map(item => ({ ...item, type: 'GAS' })),
                                ...selectedTransaction.accessoryItems.map(item => ({ ...item, type: 'ACCESSORY' }))
                              ].map((item: any, index) => (
                                <tr key={`sold-${index}`} className="border-t border-green-100">
                                  <td className="px-2.5 py-1.5 text-xs text-gray-900">
                                    {item.type === 'GAS' ? getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey) : item.productName}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">
                                    {formatCurrency(item.quantity > 0 ? Number(item.totalPrice) / Number(item.quantity) : 0)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-xs font-semibold text-gray-900">{formatCurrency(Number(item.totalPrice))}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Returned Items Table (Security Return) */}
                    {selectedTransaction.securityItems.some(item => item.isReturn) && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <Badge variant="warning" className="text-[10px] px-1.5 py-0.5">RETURNED</Badge>
                          <span className="text-xs font-medium text-gray-700">
                            {selectedTransaction.securityItems.filter(item => item.isReturn).length} item(s)
                          </span>
                          <span className="text-xs text-orange-600">(Security Returned)</span>
                        </div>
                        <div className="overflow-x-auto border border-orange-200 rounded-md">
                          <table className="w-full border-collapse">
                            <thead>
                              <tr className="bg-orange-50">
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Item</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Qty</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Refund/Unit</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Total Refund</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedTransaction.securityItems.filter(item => item.isReturn).map((item, index) => (
                                <tr key={`return-${index}`} className="border-t border-orange-100">
                                  <td className="px-2.5 py-1.5 text-xs text-gray-900">{getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey)}</td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">
                                    {formatCurrency(item.quantity > 0 ? Number(item.totalPrice) / Number(item.quantity) : 0)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-xs font-semibold text-gray-900">{formatCurrency(Number(item.totalPrice))}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Deposit Items Table (Security Taken) */}
                    {selectedTransaction.securityItems.some(item => !item.isReturn) && (
                      <div>
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <Badge variant="info" className="text-[10px] px-1.5 py-0.5">DEPOSIT</Badge>
                          <span className="text-xs font-medium text-gray-700">
                            {selectedTransaction.securityItems.filter(item => !item.isReturn).length} item(s)
                          </span>
                          <span className="text-xs text-blue-600">(Security Taken)</span>
                        </div>
                        <div className="overflow-x-auto border border-blue-200 rounded-md">
                          <table className="w-full border-collapse">
                            <thead>
                              <tr className="bg-blue-50">
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-700 uppercase">Item</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-700 uppercase">Qty</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-700 uppercase">Deposit/Unit</th>
                                <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-blue-700 uppercase">Total Deposit</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedTransaction.securityItems.filter(item => !item.isReturn).map((item, index) => (
                                <tr key={`deposit-${index}`} className="border-t border-blue-100">
                                  <td className="px-2.5 py-1.5 text-xs text-gray-900">{getCylinderTypeDisplay(item.cylinderType, item.cylinderVariantKey)}</td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                  <td className="px-2.5 py-1.5 text-xs text-gray-700">
                                    {formatCurrency(item.quantity > 0 ? Number(item.totalPrice) / Number(item.quantity) : 0)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-xs font-semibold text-gray-900">{formatCurrency(Number(item.totalPrice))}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {selectedTransaction.deliveryCharges > 0 && (
                      <div className="flex justify-between items-center px-2.5 py-1.5 bg-gray-50 rounded text-xs font-semibold border border-gray-200">
                        <span className="text-gray-900">Delivery Charges</span>
                        <span className="text-gray-900">{formatCurrency(selectedTransaction.deliveryCharges)}</span>
                      </div>
                    )}
                    {Number(selectedTransaction.discountAmount) > 0 && (
                      <div className="flex justify-between items-center px-2.5 py-1.5 bg-emerald-50 rounded text-xs font-semibold border border-emerald-200">
                        <span className="text-emerald-800">Discount</span>
                        <span className="text-emerald-800">-{formatCurrency(Number(selectedTransaction.discountAmount))}</span>
                      </div>
                    )}

                    <div className="border-t border-gray-200 pt-2.5 mt-1">
                      <div className="flex justify-between items-center text-sm font-bold">
                        <span className="text-gray-900">Net Transaction Amount:</span>
                        <span className="text-gray-900">{formatCurrency(selectedTransaction.finalAmount)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Clear Customer Records Modal (SUPER_ADMIN only) */}
      {showClearRecordsModal && (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border-0 w-full max-w-lg shadow-2xl rounded-xl bg-white overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-red-100 flex items-center justify-center text-red-600">
                  <ExclamationTriangleIcon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Clear Customer Records</h3>
                  <p className="text-xs text-gray-500">Permanently clear test records for {customer?.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!clearingRecords) {
                    setShowClearRecordsModal(false);
                    setClearRecordsError(null);
                  }
                }}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <XMarkIcon className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleClearCustomerRecords} className="p-6 space-y-4">
              {clearRecordsError && (
                <div className="p-3 bg-red-50 border-l-4 border-red-500 rounded-lg">
                  <p className="text-sm font-medium text-red-800">{clearRecordsError}</p>
                </div>
              )}

              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg space-y-1.5 text-xs text-amber-900">
                <p className="font-semibold flex items-center gap-1.5 text-amber-800">
                  <ExclamationTriangleIcon className="w-4 h-4 text-amber-600 shrink-0" />
                  What will happen:
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-amber-800/90">
                  <li>The customer profile (name, phone, address, margin category) <strong>will be kept</strong>.</li>
                  <li>All transaction history, line items, and security records will be <strong>permanently deleted</strong>.</li>
                  <li className="text-red-600 font-semibold">
                    Removing these records will cause discrepancies in all dashboards, financial revenue/profit cards, wallets &amp; bank ledgers, and closing reports.
                  </li>
                  <li>Total profit and bill sequence will <strong>reset to 0</strong>.</li>
                  <li>Any cylinders held as security deposits will be <strong>returned to inventory as EMPTY</strong>.</li>
                </ul>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Confirm Customer Name <span className="text-red-500">*</span>
                </label>
                <p className="text-[11px] text-gray-500 mb-1.5">
                  Please type <strong className="text-gray-900 font-mono select-all bg-gray-100 px-1 py-0.5 rounded">{customer?.name}</strong> to confirm.
                </p>
                <Input
                  type="text"
                  value={confirmCustomerNameInput}
                  onChange={(e) => setConfirmCustomerNameInput(e.target.value)}
                  placeholder={`Type "${customer?.name}"`}
                  className="h-9 text-sm border-gray-300 focus:ring-red-500 focus:border-red-500"
                  disabled={clearingRecords}
                  autoComplete="off"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1.5">
                  Reason for Clearing Records <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={2}
                  value={clearRecordsReason}
                  onChange={(e) => setClearRecordsReason(e.target.value)}
                  placeholder="e.g. Clearing test transactions before launch..."
                  required
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500 bg-white"
                  disabled={clearingRecords}
                />
                <p className="mt-1 text-[11px] text-gray-500">
                  This reason will be recorded in the system audit log.
                </p>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-gray-200">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowClearRecordsModal(false);
                    setClearRecordsError(null);
                  }}
                  disabled={clearingRecords}
                  className="px-5 h-9 text-sm"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={
                    clearingRecords ||
                    clearRecordsReason.trim().length < 5 ||
                    !customer?.name ||
                    confirmCustomerNameInput.trim().toLowerCase() !== customer.name.trim().toLowerCase()
                  }
                  className="px-5 h-9 text-sm bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white font-medium shadow-sm transition-colors"
                >
                  {clearingRecords ? 'Clearing Records...' : 'Confirm & Clear Records'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {selectedTransaction && (
        <UndoTransactionModal
          open={showUndoModal}
          title="Undo Transaction"
          subtitle="Full entry undo: reversing profit, stock & security holdings"
          description="This will reverse all stock, profit, and security holding entries, and mark this transaction as voided for audit history."
          summaryRows={[
            { label: 'Undoing', value: 'Entire Transaction', highlight: true },
            { label: 'Bill No.', value: selectedTransaction.billSno || 'N/A' },
            { label: 'Amount', value: formatCurrency(selectedTransaction.finalAmount) },
            { label: 'Date', value: formatDate(selectedTransaction.date) },
          ]}
          reason={undoReason}
          onReasonChange={setUndoReason}
          error={undoError}
          submitting={undoingTransaction}
          onClose={() => {
            setShowUndoModal(false);
            setUndoError(null);
          }}
          onConfirm={handleConfirmUndoTransaction}
        />
      )}
    </div>
  );
}
