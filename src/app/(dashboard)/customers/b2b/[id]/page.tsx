'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useInventoryValidation } from '@/hooks/useInventoryValidation';
import { useCylinderStock } from '@/hooks/useCylinderStock';
import { ProfessionalAccessorySelector } from '@/components/ui/ProfessionalAccessorySelector';
import { CustomSelect } from '@/components/ui/select-custom';
import { getCylinderTypeDisplayName, getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { calculateGasUnitCostFromPlant } from '@/lib/gas-profit';
import { parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { formatB2bItemCylinderLabel } from '@/lib/b2b-transaction-item-variant';
import { OPENING_BALANCE_NOTE, OPENING_DUES_NOTE, OPENING_DUES_REF } from '@/lib/b2b-opening-entries';
import {
  BALANCE_DISCOUNT_REF,
  balanceDiscountNotes,
  isBalanceDiscountTransaction,
} from '@/lib/b2b-balance-discount';
import { billDiscountAmount, displayedSaleDebit } from '@/lib/b2b-bill-discount';
import { combineLocalDateAndTime, nowLocalTime, todayLocalDate } from '@/lib/financial-period';
import {
  ArrowLeftIcon,
  DocumentTextIcon,
  CreditCardIcon,
  ArrowPathIcon,
  PrinterIcon,
  DocumentArrowDownIcon,
  EyeIcon,
  BuildingOfficeIcon,
  CurrencyDollarIcon,
  CubeIcon,
  CalculatorIcon,
  CalendarIcon,
  FunnelIcon,
  XMarkIcon,
  PlusIcon,
  TagIcon,
  ShareIcon,
  LockClosedIcon,
  TrashIcon,
  ExclamationTriangleIcon,
  EllipsisVerticalIcon
} from '@heroicons/react/24/outline';
import { sharePdfFromUrl, downloadPdfBlob } from '@/lib/sharePdf';
import { PAYMENT_METHOD_OPTIONS, formatPaymentMethodLabel } from '@/lib/payment-methods';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';
import { UndoTransactionModal } from '@/components/customers/UndoTransactionModal';
import { CustomerDetailSkeleton } from '@/components/skeletons';
import {
  canUndoTransaction,
  transactionUndoWindowRemainingMs,
  formatTransactionUndoWindowRemaining,
  TRANSACTION_UNDO_WINDOW_MESSAGE,
} from '@/lib/transaction-undo-window';

interface B2BCustomer {
  id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string | null;
  address: string | null;
  creditLimit: number | null;
  paymentTermsDays: number;
  ledgerBalance: number;
  domestic118kgDue: number;
  standard15kgDue: number;
  commercial454kgDue: number;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  marginCategory?: {
    id: string;
    name: string;
    marginPerKg: number;
  };
}

interface B2BTransaction {
  id: string;
  transactionType: string;
  billSno: string;
  date: string;
  time: string;
  totalAmount: number;
  discountAmount?: number | null;
  paidAmount?: number | null;
  unpaidAmount?: number | null;
  paymentMethod?: string | null;
  paymentStatus?: 'UNPAID' | 'PARTIAL' | 'FULLY_PAID' | null;
  paymentReference: string | null;
  notes: string | null;
  voided: boolean;
  voidedBy?: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  items: B2BTransactionItem[];
  runningBalance?: number;
  balanceImpact?: number;
  createdAt?: string;
}

interface B2BTransactionItem {
  id: string;
  productName: string;
  quantity: number;
  pricePerItem: number;
  totalPrice: number;
  cylinderType: string | null;
  cylinderVariantKey?: string | null;
  returnedCondition: string | null;
  remainingKg: number | null;
  originalSoldPrice: number | null;
  buybackRate: number | null;
  buybackPricePerItem: number | null;
  buybackTotal: number | null;
  category?: string | null;
  costPrice?: number | null;
  sellingPrice?: number | null;
}

interface CustomerLedgerResponse {
  customer: B2BCustomer;
  transactions: B2BTransaction[];
  summary?: {
    netBalance: number; // Negative when customer owes, positive when customer has credit
    totalIn: number; // Payments received
    totalOut: number; // Sales made
    totalProfit?: number; // Total profit from all sales
    ledgerBalance: number; // Original for internal calculations
    isFiltered?: boolean;
    hasStartDate?: boolean;
    hasEndDate?: boolean;
    openingBalance?: number;
    periodNetChange?: number;
    closingBalance?: number;
  };
  pagination: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

export default function B2BCustomerDetailPage() {
  const router = useRouter();
  const params = useParams();
  const customerId = params.id as string;
  const { data: session } = useSession();

  const [customer, setCustomer] = useState<B2BCustomer | null>(null);
  const [transactions, setTransactions] = useState<B2BTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    netBalance: number;
    totalIn: number;
    totalOut: number;
    totalProfit?: number;
    isFiltered?: boolean;
    hasStartDate?: boolean;
    hasEndDate?: boolean;
    openingBalance?: number;
    periodNetChange?: number;
    closingBalance?: number;
  } | null>(null);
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
  const [draftDateFilter, setDraftDateFilter] = useState({
    startDate: '',
    endDate: ''
  });
  const [showDateFilter, setShowDateFilter] = useState(false);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const lastDuesKeyRef = useRef<string>('');

  // Report states
  const [reportDateFilter, setReportDateFilter] = useState({
    startDate: '',
    endDate: ''
  });
  const [showReportDateFilter, setShowReportDateFilter] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState(false);
  const [sharingReport, setSharingReport] = useState(false);
  const [sharingTransaction, setSharingTransaction] = useState(false);

  // Transaction form states
  const [showTransactionForm, setShowTransactionForm] = useState(false);
  const [submittingTransaction, setSubmittingTransaction] = useState(false);
  const isSubmittingRef = useRef(false);
  const [transactionType, setTransactionType] = useState<'SALE' | 'PAYMENT' | 'BUYBACK' | 'RETURN_EMPTY' | 'UNIFIED'>('UNIFIED');
  const [transactionDate, setTransactionDate] = useState(todayLocalDate);
  const [transactionTime, setTransactionTime] = useState(new Date().toTimeString().slice(0, 5));

  // Unified form section collapse states
  const [deliveryExpanded, setDeliveryExpanded] = useState(true);
  const [returnsExpanded, setReturnsExpanded] = useState(false);
  const [accessoriesExpanded, setAccessoriesExpanded] = useState(false);
  const [paymentExpanded, setPaymentExpanded] = useState(false);

  // Return items for unified form (separate from delivery gasItems concept)
  const [returnItems, setReturnItems] = useState([
    { cylinderVariantKey: '', cylinderType: '', emptyReturned: 0, buybackQuantity: 0, remainingKg: 0, originalSoldPrice: 0, buybackRate: 0.6, buybackCredit: 0 }
  ]);

  // Transaction detail modal states
  const [selectedTransaction, setSelectedTransaction] = useState<B2BTransaction | null>(null);
  const [showTransactionDetail, setShowTransactionDetail] = useState(false);
  const [loadingTransaction, setLoadingTransaction] = useState(false);
  const [undoingTransaction, setUndoingTransaction] = useState(false);
  const [showUndoModal, setShowUndoModal] = useState(false);
  const [undoReason, setUndoReason] = useState('');
  const [undoError, setUndoError] = useState<string | null>(null);
  // Ticks so the undo button locks on screen when the 24h window closes.
  const [now, setNow] = useState(() => Date.now());

  // Payment form states (for separate PAYMENT transactions)
  const { options: paymentMethodOptions } = usePaymentWallets();
  const [paymentAgainst, setPaymentAgainst] = useState('');
  const [paymentQuantity, setPaymentQuantity] = useState(0);

  // Payment states for SALE form (payment on sale)
  const [salePaymentAmount, setSalePaymentAmount] = useState(0);
  const [discountInput, setDiscountInput] = useState(0);
  const [salePaymentMethod, setSalePaymentMethod] = useState('CASH');
  const [salePaymentReference, setSalePaymentReference] = useState('');
  const [isAutoPayment, setIsAutoPayment] = useState(false); // Track if payment should auto-sync with net amount

  // Gas transaction form data - now supports dynamic rows
  const [gasItems, setGasItems] = useState([
    { cylinderVariantKey: '', cylinderType: '', delivered: 0, pricePerItem: 0, costPrice: 0, emptyReturned: 0, remainingDue: 0, remainingKg: 0, originalSoldPrice: 0, buybackRate: 0.6, buybackPricePerItem: 0, buybackTotal: 0 }
  ]);

  // Available cylinder types from inventory
  const [availableCylinderTypes, setAvailableCylinderTypes] = useState<Array<{
    type: string;
    typeEnum: string;
    variantKey: string;
    full: number;
    empty: number;
    total: number;
  }>>([]);
  const [loadingCylinderTypes, setLoadingCylinderTypes] = useState(false);

  // Pricing information
  const [pricingInfo, setPricingInfo] = useState<any>(null);

  // Cylinder dues (dynamic)
  const [cylinderDues, setCylinderDues] = useState<Array<{
    cylinderType: string;
    variantKey?: string;
    displayName: string;
    count: number;
    buybackWeight?: number;
    buybackCredit?: number;
  }>>([]);
  const [periodCylinderDues, setPeriodCylinderDues] = useState<Array<{
    cylinderType: string;
    variantKey?: string;
    displayName: string;
    count: number;
  }> | null>(null);
  const [loadingCylinderDues, setLoadingCylinderDues] = useState(false);
  const [hasLoadedCylinderDues, setHasLoadedCylinderDues] = useState(false);

  // Inventory validation
  const { validateInventory, isFieldValid, hasAnyErrors, clearValidationError, clearAllValidationErrors } = useInventoryValidation();

  // Cylinder stock — only while transaction form is open (avoids mount-time inventory scans)
  const { cylinders: cylinderStock, loading: stockLoading, getCylinderStock } = useCylinderStock({
    enabled: showTransactionForm,
  });

  // Accessory validation state
  const [hasAccessoryErrors, setHasAccessoryErrors] = useState(false);

  // Enhanced validation state for auto-scroll
  const [hasInventoryErrors, setHasInventoryErrors] = useState(false);
  const [firstInvalidInventoryItem, setFirstInvalidInventoryItem] = useState<{ category: string, index: number } | null>(null);
  const [firstInvalidCylinderIndex, setFirstInvalidCylinderIndex] = useState<number | null>(null);

  // Opening balances setup (only available for brand-new B2B customers).
  // These reuse the standard transaction pipeline so net balance & cylinder
  // dues update exactly like any other transaction — nothing is altered.
  // Note markers live in '@/lib/b2b-opening-entries' (shared with the reports).
  const [showOpeningBalanceModal, setShowOpeningBalanceModal] = useState(false);
  const [openingBalanceAmount, setOpeningBalanceAmount] = useState('');
  const [openingBalanceDirection, setOpeningBalanceDirection] = useState<'OWES' | 'CREDIT'>('OWES');
  const [openingBalanceDate, setOpeningBalanceDate] = useState(todayLocalDate);
  const [openingBalanceTime, setOpeningBalanceTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [submittingOpeningBalance, setSubmittingOpeningBalance] = useState(false);

  const [showBalanceDiscountModal, setShowBalanceDiscountModal] = useState(false);
  const [balanceDiscountAmount, setBalanceDiscountAmount] = useState('');
  const [balanceDiscountReason, setBalanceDiscountReason] = useState('');
  const [balanceDiscountDate, setBalanceDiscountDate] = useState(todayLocalDate);
  const [balanceDiscountTime, setBalanceDiscountTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [submittingBalanceDiscount, setSubmittingBalanceDiscount] = useState(false);

  const [showOpeningDuesModal, setShowOpeningDuesModal] = useState(false);
  const [openingDuesRows, setOpeningDuesRows] = useState<Array<{ variantKey: string; quantity: number }>>([
    { variantKey: '', quantity: 0 },
  ]);
  const [openingDuesDate, setOpeningDuesDate] = useState(todayLocalDate);
  const [openingDuesTime, setOpeningDuesTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [submittingOpeningDues, setSubmittingOpeningDues] = useState(false);

  // Clear customer test records (SUPER_ADMIN only)
  const [showClearRecordsModal, setShowClearRecordsModal] = useState(false);
  const [clearRecordsReason, setClearRecordsReason] = useState('');
  const [confirmCustomerNameInput, setConfirmCustomerNameInput] = useState('');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [clearingRecords, setClearingRecords] = useState(false);
  const [clearRecordsError, setClearRecordsError] = useState<string | null>(null);

  // Margin category editing
  const [showCategoryEdit, setShowCategoryEdit] = useState(false);
  const [marginCategories, setMarginCategories] = useState<any[]>([]);
  const [loadingCategories, setLoadingCategories] = useState(true);
  const [updatingCategory, setUpdatingCategory] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('');

  // Accessories transaction form data - now with professional structure
  const [accessoryItems, setAccessoryItems] = useState<Array<{
    id: string;
    category: string;
    itemType: string;
    quantity: number;
    costPerPiece: number;
    pricePerItem: number;
    totalPrice: number;
    availableStock: number;
    // Vaporizer-specific fields
    isVaporizer: boolean;
    usagePrice: number; // Cost Price - for charging usage (not deducted from inventory)
    sellingPrice: number; // Selling Price - for selling vaporizer (deducted from inventory)
    markup: number; // Markup percentage for regular accessories (0-100)
  }>>([]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (customerId) {
      void fetchCustomerLedger();
    }
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [customerId, pagination.page, dateFilter.startDate, dateFilter.endDate]);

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

  // Fetch margin categories for B2B customers
  useEffect(() => {
    const fetchMarginCategories = async () => {
      try {
        const response = await fetch('/api/admin/margin-categories?customerType=B2B&activeOnly=true');
        if (response.ok) {
          const data = await response.json();
          setMarginCategories(data);
        }
      } catch (error) {
        console.error('Error fetching margin categories:', error);
      } finally {
        setLoadingCategories(false);
      }
    };

    fetchMarginCategories();
  }, []);

  // Fetch available cylinder types when needed for forms (not on every page load)
  useEffect(() => {
    if (!showTransactionForm && !showOpeningDuesModal) return;

    const fetchAvailableCylinderTypes = async () => {
      try {
        setLoadingCylinderTypes(true);
        const response = await fetch('/api/inventory/cylinders/stats');
        if (response.ok) {
          const data = await response.json();
          if (data.success && data.stats) {
            // Show all cylinder types from inventory (including those with 0 stock)
            // This allows selection of any cylinder type that exists in the inventory
            setAvailableCylinderTypes(data.stats);
          }
        }
      } catch (error) {
        console.error('Error fetching available cylinder types:', error);
      } finally {
        setLoadingCylinderTypes(false);
      }
    };

    fetchAvailableCylinderTypes();
    if (showTransactionForm) {
      void fetchCalculatedPrices();
    }
  }, [showTransactionForm, showOpeningDuesModal]);

  // Update gas items with current cylinder dues when customer data loads
  useEffect(() => {
    if (customer) {
      setGasItems(prevItems =>
        prevItems.map(item => ({
          ...item,
          remainingDue: getCurrentCylinderDue(
            item.cylinderVariantKey || item.cylinderType,
          ),
        }))
      );
    }
  }, [customer]);

  // Auto-populate original prices from pricing system when pricing info is available (for BUYBACK)
  // This is now handled in updateGasItem when cylinderType is selected

  // Update remaining due calculation when transaction type changes
  useEffect(() => {
    if (customer) {
      setGasItems(prevItems =>
        prevItems.map(item => {
          const currentDue = getCurrentCylinderDue(
            item.cylinderVariantKey || item.cylinderType,
          );
          let newRemainingDue = currentDue;

          if (transactionType === 'SALE') {
            // For sales: add delivered cylinders to current due
            newRemainingDue = currentDue + (item.delivered || 0);
          } else if (transactionType === 'BUYBACK' || transactionType === 'RETURN_EMPTY') {
            // For returns: subtract returned cylinders from current due
            newRemainingDue = Math.max(0, currentDue - (item.emptyReturned || 0));
          }

          return {
            ...item,
            remainingDue: newRemainingDue
          };
        })
      );
    }
  }, [transactionType, customer]);

  // Check for cylinder validation errors when gasItems or validation state changes
  useEffect(() => {
    checkCylinderValidationErrors();
  }, [gasItems, cylinderStock, transactionType]);


  const fetchCustomerLedger = async (options?: { forceDues?: boolean }) => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    const isInitialLoad = !customer;
    const duesKey = `${customerId}|${dateFilter.startDate}|${dateFilter.endDate}`;
    const shouldFetchDues = Boolean(options?.forceDues) || lastDuesKeyRef.current !== duesKey;

    if (isInitialLoad) {
      setLoading(true);
    } else {
      setIsRefreshing(true);
    }
    if (shouldFetchDues && !hasLoadedCylinderDues) {
      setLoadingCylinderDues(true);
    }

    try {
      const ledgerParams = new URLSearchParams({
        page: pagination.page.toString(),
        limit: pagination.limit.toString(),
      });
      if (dateFilter.startDate) ledgerParams.append('startDate', dateFilter.startDate);
      if (dateFilter.endDate) ledgerParams.append('endDate', dateFilter.endDate);

      const duesParams = new URLSearchParams();
      if (dateFilter.startDate) duesParams.append('startDate', dateFilter.startDate);
      if (dateFilter.endDate) duesParams.append('endDate', dateFilter.endDate);

      const [ledgerResponse, duesResponse] = await Promise.all([
        fetch(`/api/customers/b2b/${customerId}/ledger?${ledgerParams.toString()}`, {
          signal: controller.signal,
        }),
        shouldFetchDues
          ? fetch(`/api/customers/b2b/${customerId}/cylinder-dues?${duesParams.toString()}`, {
              signal: controller.signal,
            })
          : Promise.resolve(null),
      ]);

      if (!ledgerResponse.ok) {
        throw new Error('Failed to fetch customer ledger');
      }

      const [data, duesData] = await Promise.all([
        ledgerResponse.json() as Promise<CustomerLedgerResponse>,
        duesResponse && duesResponse.ok ? duesResponse.json() : Promise.resolve(null),
      ]);

      if (controller.signal.aborted) return;

      // Commit ledger, summary, and cylinder dues together in a single render frame
      setCustomer(data.customer);
      setTransactions(data.transactions);
      setPagination(data.pagination);

      if (data.summary) {
        setSummary(data.summary);
      } else {
        const netBalance = -(data.customer.ledgerBalance);
        setSummary({
          netBalance,
          totalIn: 0,
          totalOut: 0,
        });
      }

      if (duesData?.success && duesData.cylinderDues) {
        setCylinderDues(duesData.cylinderDues);
        setPeriodCylinderDues(duesData.periodCylinderDues ?? null);
        setHasLoadedCylinderDues(true);
        lastDuesKeyRef.current = duesKey;
      }

      if (!pricingInfo) {
        void fetchCalculatedPrices();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof Error && err.name === 'AbortError') return;
      console.error('Error fetching customer ledger:', err);
      setError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      if (fetchAbortRef.current === controller) {
        setLoading(false);
        setIsRefreshing(false);
        setLoadingCylinderDues(false);
      }
    }
  };

  const fetchCalculatedPrices = async () => {
    try {
      const response = await fetch(`/api/pricing/calculate?customerId=${customerId}&customerType=B2B`);

      if (response.ok) {
        const pricingData = await response.json();
        setPricingInfo(pricingData);
      }
    } catch (error) {
      console.error('Error fetching calculated prices:', error);
    }
  };

  const handleDownloadReport = async () => {
    if (!customer) return;

    setDownloadingReport(true);
    try {
      const params = new URLSearchParams();
      if (reportDateFilter.startDate) {
        params.append('startDate', reportDateFilter.startDate);
      }
      if (reportDateFilter.endDate) {
        params.append('endDate', reportDateFilter.endDate);
      }

      const response = await fetch(`/api/customers/b2b/${customerId}/report?${params.toString()}`);

      if (!response.ok) {
        throw new Error('Failed to generate report');
      }

      const blob = await response.blob();
      await downloadPdfBlob(blob, `B2B-Transaction-Report-${customer.name}-${new Date().toISOString().split('T')[0]}.pdf`);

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
      if (reportDateFilter.startDate) {
        params.append('startDate', reportDateFilter.startDate);
      }
      if (reportDateFilter.endDate) {
        params.append('endDate', reportDateFilter.endDate);
      }

      const result = await sharePdfFromUrl({
        url: `/api/customers/b2b/${customerId}/report?${params.toString()}`,
        fileName: `B2B-Transaction-Report-${customer.name}-${new Date().toISOString().split('T')[0]}.pdf`,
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
        url: `/api/customers/b2b/transactions/${selectedTransaction.id}/report`,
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

  const updateCustomerCategory = async () => {
    if (!selectedCategoryId) {
      alert('Please select a category first');
      return;
    }

    try {
      setUpdatingCategory(true);

      const response = await fetch(`/api/customers/b2b/${customerId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          marginCategoryId: selectedCategoryId
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        console.error('API Error:', errorData);
        throw new Error(`Failed to update customer category: ${errorData.error || 'Unknown error'}`);
      }

      // Refresh customer data and pricing
      await Promise.all([
        fetchCustomerLedger(),
        fetchCalculatedPrices()
      ]);

      setShowCategoryEdit(false);
      setSelectedCategoryId('');
      alert('Customer margin category updated successfully!');
    } catch (error) {
      console.error('Error updating customer category:', error);
      alert(`Failed to update customer category: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setUpdatingCategory(false);
    }
  };

  const handleModalOpen = () => {
    setSelectedCategoryId(customer?.marginCategory?.id || '');
    setShowCategoryEdit(true);
  };

  const formatCurrency = (amount: number) => {
    const normalized = Math.round(amount) === 0 ? 0 : amount;
    return new Intl.NumberFormat('en-PK', {
      style: 'currency',
      currency: 'PKR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(normalized);
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-PK');
  };

  const formatFilterDateShort = (isoDate: string) => {
    const trimmed = isoDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return isoDate;
    return new Date(`${trimmed}T00:00:00.000Z`).toLocaleDateString('en-PK', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  };

  const formatTime = (timeString: string) => {
    return new Date(timeString).toLocaleTimeString('en-PK', {
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const getCylinderTypeDisplay = (type: string | null) => {
    if (!type) return 'N/A';
    return getCylinderTypeDisplayName(type);
  };

  // Get full stock count for a cylinder type (FULL status only)
  // Aggregates full count for the selected cylinder type from inventory
  const getFullStockCount = (cylinderKey: string): number => {
    if (!cylinderKey) return 0;
    const byVariant = availableCylinderTypes.find(stat => stat.variantKey === cylinderKey);
    if (byVariant) return byVariant.full;
    const byEnum = availableCylinderTypes.find(stat => stat.typeEnum === cylinderKey);
    return byEnum ? byEnum.full : 0;
  };

  // Get display name for cylinder type from available types
  const getCylinderDisplayName = (cylinderKey: string): string => {
    if (!cylinderKey) return 'Select cylinder type';
    const byVariant = availableCylinderTypes.find(stat => stat.variantKey === cylinderKey);
    if (byVariant) return byVariant.type;
    const byEnum = availableCylinderTypes.find(stat => stat.typeEnum === cylinderKey);
    if (byEnum) return byEnum.type;
    const parsed = parseCylinderVariantKey(cylinderKey);
    return parsed
      ? getCylinderTypeDisplayName(parsed.cylinderType)
      : getCylinderTypeDisplayName(cylinderKey);
  };

  // Get display name for transaction item (for ledger display)
  const getTransactionItemDisplayName = (item: B2BTransactionItem): string => {
    if (item.cylinderType) {
      const vk = item.cylinderVariantKey?.trim();
      if (vk) {
        const byVk = availableCylinderTypes.find(stat => stat.variantKey === vk);
        if (byVk) return byVk.type;
        return formatB2bItemCylinderLabel(item);
      }
      const cylinderStat = availableCylinderTypes.find(stat => stat.typeEnum === item.cylinderType);
      if (cylinderStat) {
        return cylinderStat.type;
      }
      return getCylinderTypeDisplayName(item.cylinderType);
    }
    return item.productName;
  };

  // Add a new gas item row
  const addGasItemRow = () => {
    setGasItems([...gasItems, {
      cylinderVariantKey: '',
      cylinderType: '',
      delivered: 0,
      pricePerItem: 0,
      costPrice: 0,
      emptyReturned: 0,
      remainingDue: 0,
      remainingKg: 0,
      originalSoldPrice: 0,
      buybackRate: 0.6,
      buybackPricePerItem: 0,
      buybackTotal: 0
    }]);
  };

  // Remove a gas item row
  const removeGasItemRow = (index: number) => {
    if (gasItems.length > 1) {
      const newItems = gasItems.filter((_, i) => i !== index);
      setGasItems(newItems);
    }
  };

  const calculateBuybackAmount = (originalPrice: number, remainingKg: number, totalKg: number, buybackRate: number) => {
    const remainingPercentage = remainingKg / totalKg;
    return originalPrice * remainingPercentage * buybackRate;
  };

  const updateGasItem = (index: number, field: string, value: any) => {
    const newItems = [...gasItems];
    const oldItem = newItems[index];

    const stockLookupKey =
      newItems[index].cylinderVariantKey || newItems[index].cylinderType;

    // Clamp delivered quantity to available stock
    if (field === 'delivered') {
      const maxStock = getFullStockCount(stockLookupKey);
      // Ensure positive and typically not exceeding stock (though 0 stock with >0 delivered is possible if they force it, but better to clamp)
      const clampedValue = Math.max(0, Math.min(value, maxStock));
      newItems[index] = { ...newItems[index], [field]: clampedValue };
    } else if (field === 'cylinderVariantKey') {
      const parsed = parseCylinderVariantKey(value);
      newItems[index] = {
        ...newItems[index],
        cylinderVariantKey: value as string,
        cylinderType: parsed?.cylinderType ?? '',
      };
    } else {
      newItems[index] = { ...newItems[index], [field]: value };
    }

    const cylTypeForPricing = newItems[index].cylinderType;

    // Reset delivered quantity when cylinder variant/type changes
    if (
      (field === 'cylinderVariantKey' || field === 'cylinderType') &&
      value !== (field === 'cylinderVariantKey' ? oldItem.cylinderVariantKey : oldItem.cylinderType) &&
      (field === 'cylinderVariantKey' ? oldItem.cylinderVariantKey : oldItem.cylinderType) !== ''
    ) {
      newItems[index].delivered = 0;
    }

    // Auto-calculate price when cylinder type / variant is selected (based on customer's margin category)
    if (
      (field === 'cylinderVariantKey' || field === 'cylinderType') &&
      cylTypeForPricing &&
      pricingInfo
    ) {
      let calculatedPrice = 0;

      // Try to get precise price from finalPrices first
      if (pricingInfo.finalPrices) {
        switch (cylTypeForPricing) {
          case 'DOMESTIC_11_8KG':
            calculatedPrice = pricingInfo.finalPrices.domestic118kg;
            break;
          case 'STANDARD_15KG':
            calculatedPrice = pricingInfo.finalPrices.standard15kg;
            break;
          case 'COMMERCIAL_45_4KG':
            calculatedPrice = pricingInfo.finalPrices.commercial454kg;
            break;
        }
      }

      // Fallback to calculation if finalPrices not available or didn't match
      if (!calculatedPrice && pricingInfo.calculation?.endPricePerKg) {
        const cylinderCapacity = getCapacityFromTypeString(cylTypeForPricing);
        if (cylinderCapacity > 0) {
          calculatedPrice = Math.round(pricingInfo.calculation.endPricePerKg * cylinderCapacity);
        }
      }

      if (calculatedPrice > 0) {
        if (transactionType === 'SALE' || transactionType === 'UNIFIED') {
          newItems[index].pricePerItem = Math.round(calculatedPrice);
        } else if (transactionType === 'BUYBACK') {
          // For buyback, set originalSoldPrice (the price the cylinder was originally sold at)
          newItems[index].originalSoldPrice = Math.round(calculatedPrice);
        }
      }

      // Persist last gas purchase cost (11.8kg base), falling back to plant price when none exists yet
      const costBase118 =
        Number(pricingInfo?.costBasePrice?.price118kg ?? pricingInfo?.plantPrice?.price118kg) || 0;
      const capacityForCost = getCapacityFromTypeString(cylTypeForPricing);
      newItems[index].costPrice = calculateGasUnitCostFromPlant(costBase118, capacityForCost);
    } else if (
      (field === 'cylinderVariantKey' || field === 'cylinderType') &&
      !cylTypeForPricing
    ) {
      newItems[index].costPrice = 0;
    }

    // Auto-apply calculated price when delivered quantity is set (fallback for old logic)
    if (field === 'delivered' && value > 0 && pricingInfo && !newItems[index].pricePerItem) {
      const cylinderType = newItems[index].cylinderType;
      if (cylinderType) {
        const cylinderCapacity = getCapacityFromTypeString(cylinderType);
        if (cylinderCapacity > 0 && pricingInfo.calculation?.endPricePerKg) {
          const calculatedPrice = Math.round(pricingInfo.calculation.endPricePerKg * cylinderCapacity);
          newItems[index].pricePerItem = calculatedPrice;
        }
        if (!newItems[index].costPrice) {
          const costBase118 =
            Number(pricingInfo?.costBasePrice?.price118kg ?? pricingInfo?.plantPrice?.price118kg) || 0;
          newItems[index].costPrice = calculateGasUnitCostFromPlant(costBase118, cylinderCapacity);
        }
      }
    }

    // Calculate buyback if it's a buyback transaction
    if (transactionType === 'BUYBACK') {
      const buybackRate = newItems[index].buybackRate || 0.6; // Default to 60% if not set
      if (newItems[index].remainingKg > 0 && newItems[index].originalSoldPrice > 0 && newItems[index].cylinderType) {
        // Get total capacity dynamically from cylinder type
        const totalKg = getCapacityFromTypeString(newItems[index].cylinderType);
        if (totalKg > 0) {
          const buybackAmount = calculateBuybackAmount(newItems[index].originalSoldPrice, newItems[index].remainingKg, totalKg, buybackRate);
          newItems[index].buybackPricePerItem = buybackAmount;
          newItems[index].buybackTotal = buybackAmount * (newItems[index].emptyReturned || 0);
        } else {
          newItems[index].buybackPricePerItem = 0;
          newItems[index].buybackTotal = 0;
        }
      } else {
        // Reset buyback amounts if conditions not met
        newItems[index].buybackPricePerItem = 0;
        newItems[index].buybackTotal = 0;
      }
    }

    // Calculate remaining cylinders due based on transaction type
    if (customer) {
      const lookupKey =
        newItems[index].cylinderVariantKey || newItems[index].cylinderType;
      const currentDue = getCurrentCylinderDue(lookupKey);
      let newRemainingDue = currentDue;

      if (transactionType === 'SALE') {
        // For sales: add delivered cylinders to current due
        newRemainingDue = currentDue + (newItems[index].delivered || 0);
      } else if (transactionType === 'BUYBACK' || transactionType === 'RETURN_EMPTY') {
        // For returns: subtract returned cylinders from current due
        newRemainingDue = Math.max(0, currentDue - (newItems[index].emptyReturned || 0));
      }

      newItems[index].remainingDue = newRemainingDue;
    }

    setGasItems(newItems);

    // Validate inventory when quantity or variant changes
    if (
      (field === 'delivered' || field === 'cylinderVariantKey') &&
      transactionType === 'SALE'
    ) {
      const cylinders = newItems
        .filter(item => item.delivered > 0)
        .map(item => ({
          cylinderType: item.cylinderType,
          cylinderVariantKey: item.cylinderVariantKey || undefined,
          requested: item.delivered
        }));

      const accessories = accessoryItems
        .filter(item => item.quantity > 0)
        .map(item => ({
          itemName: item.category,
          itemType: item.category === 'Stove' ? 'stove' :
            item.category.includes('Regulator') ? 'regulator' :
              item.category.includes('Pipe') ? 'gasPipe' : 'product',
          quality: item.itemType || '',
          requested: item.quantity
        }));

      validateInventory(cylinders, accessories);
    }

    // Check if we need to clear validation errors for reduced quantities / variant changes
    if (field === 'delivered' || field === 'cylinderVariantKey') {
      // Trigger validation to check if the new quantity is valid
      setTimeout(() => {
        const cylinders = newItems
          .filter(item => item.delivered > 0)
          .map(item => ({
            cylinderType: item.cylinderType,
            cylinderVariantKey: item.cylinderVariantKey || undefined,
            requested: item.delivered
          }));

        const accessories = accessoryItems
          .filter(item => item.quantity > 0)
          .map(item => ({
            itemName: item.category,
            itemType: item.category === 'Stove' ? 'stove' :
              item.category.includes('Regulator') ? 'regulator' :
                item.category.includes('Pipe') ? 'gasPipe' : 'product',
            quality: item.itemType || '',
            requested: item.quantity
          }));

        validateInventory(cylinders, accessories);
      }, 100);
    }
  };

  // Handle inventory validation changes
  const handleInventoryValidationChange = (hasErrors: boolean, firstInvalidItem?: { category: string, index: number }) => {
    setHasInventoryErrors(hasErrors);
    setFirstInvalidInventoryItem(firstInvalidItem || null);
  };

  // Check for cylinder validation errors
  const checkCylinderValidationErrors = () => {
    if (transactionType !== 'SALE') {
      setFirstInvalidCylinderIndex(null);
      return;
    }

    let firstInvalidIndex: number | null = null;
    const hasErrors = gasItems.some((item, index) => {
      if (item.delivered > 0) {
        const stockAvailable = getFullStockCount(
          item.cylinderVariantKey || item.cylinderType,
        );
        const isExceedingStock =
          stockAvailable > 0 && item.delivered > stockAvailable;
        if (isExceedingStock) {
          if (firstInvalidIndex === null) {
            firstInvalidIndex = index;
          }
          return true;
        }
      }
      return false;
    });

    setFirstInvalidCylinderIndex(firstInvalidIndex);
  };

  // Scroll to and focus on the first invalid cylinder item
  const scrollToInvalidCylinderItem = () => {
    if (firstInvalidCylinderIndex !== null) {
      const elementId = `cylinder-item-${firstInvalidCylinderIndex}`;
      const element = document.getElementById(elementId);

      if (element) {
        // Smooth scroll to the element
        element.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        // Add a temporary highlight effect
        element.classList.add('ring-2', 'ring-red-500', 'ring-opacity-75');

        // Focus on the quantity input within that cylinder item
        const quantityInput = element.querySelector('input[type="number"]') as HTMLInputElement;
        if (quantityInput) {
          setTimeout(() => {
            quantityInput.focus();
            quantityInput.select(); // Select the text for easy editing
          }, 500); // Wait for scroll to complete
        }

        // Remove highlight after 3 seconds
        setTimeout(() => {
          element.classList.remove('ring-2', 'ring-red-500', 'ring-opacity-75');
        }, 3000);
      }
    }
  };

  // Scroll to and focus on the first invalid inventory item
  const scrollToInvalidInventoryItem = () => {
    if (firstInvalidInventoryItem) {
      const { category, index } = firstInvalidInventoryItem;
      const elementId = `inventory-item-${category}-${index}`;
      const element = document.getElementById(elementId);

      if (element) {
        // Smooth scroll to the element
        element.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        // Add a temporary highlight effect
        element.classList.add('ring-2', 'ring-red-500', 'ring-opacity-75');

        // Focus on the quantity input within that inventory item
        const quantityInput = element.querySelector('input[type="number"]') as HTMLInputElement;
        if (quantityInput) {
          setTimeout(() => {
            quantityInput.focus();
            quantityInput.select(); // Select the text for easy editing
          }, 500); // Wait for scroll to complete
        }

        // Remove highlight after 3 seconds
        setTimeout(() => {
          element.classList.remove('ring-2', 'ring-red-500', 'ring-opacity-75');
        }, 3000);
      }
    }
  };

  const applyCalculatedPrices = () => {
    if (!pricingInfo) return;

    const costBase118 =
      Number(pricingInfo?.costBasePrice?.price118kg ?? pricingInfo?.plantPrice?.price118kg) || 0;

    const updatedItems = gasItems.map(item => {
      let calculatedPrice = 0;

      switch (item.cylinderType) {
        case 'DOMESTIC_11_8KG':
          calculatedPrice = pricingInfo.finalPrices.domestic118kg;
          break;
        case 'STANDARD_15KG':
          calculatedPrice = pricingInfo.finalPrices.standard15kg;
          break;
        case 'COMMERCIAL_45_4KG':
          calculatedPrice = pricingInfo.finalPrices.commercial454kg;
          break;
      }

      const capacity = item.cylinderType ? getCapacityFromTypeString(item.cylinderType) : 0;

      return {
        ...item,
        pricePerItem: calculatedPrice > 0 ? Math.round(calculatedPrice) : item.pricePerItem,
        costPrice: calculateGasUnitCostFromPlant(costBase118, capacity) || item.costPrice || 0,
      };
    });

    setGasItems(updatedItems);
  };

  const getCurrentCylinderDue = (cylinderKey: string) => {
    if (!cylinderKey) return 0;

    const byVariant = cylinderDues.find(d => d.variantKey === cylinderKey);
    if (byVariant !== undefined) return byVariant.count;

    return cylinderDues.find(d => d.cylinderType === cylinderKey)?.count ?? 0;
  };

  // ========== UNIFIED TRANSACTION HELPERS ==========

  // Add a new return item row
  const addReturnItemRow = () => {
    setReturnItems([...returnItems, {
      cylinderVariantKey: '',
      cylinderType: '',
      emptyReturned: 0,
      buybackQuantity: 0,
      remainingKg: 0,
      originalSoldPrice: 0,
      buybackRate: 0.6,
      buybackCredit: 0
    }]);
  };

  // Remove a return item row
  const removeReturnItemRow = (index: number) => {
    if (returnItems.length > 1) {
      const newItems = returnItems.filter((_, i) => i !== index);
      setReturnItems(newItems);
    }
  };

  // Update return item
  const updateReturnItem = (index: number, field: string, value: any) => {
    const newItems = [...returnItems];

    if (field === 'cylinderVariantKey') {
      const parsed = parseCylinderVariantKey(value);
      newItems[index] = {
        ...newItems[index],
        cylinderVariantKey: value as string,
        cylinderType: parsed?.cylinderType ?? '',
      };
    } else if (field === 'emptyReturned' || field === 'buybackQuantity') {
      const item = newItems[index];
      const dueKey = item.cylinderVariantKey || item.cylinderType;
      const maxDue = getCurrentCylinderDue(dueKey);

      if (field === 'emptyReturned') {
        const currentBuyback = item.buybackQuantity || 0;
        const maxAllowed = Math.max(0, maxDue - currentBuyback);
        const clampedValue = Math.max(0, Math.min(value, maxAllowed));
        newItems[index] = { ...newItems[index], [field]: clampedValue };
      } else {
        const currentEmpty = item.emptyReturned || 0;
        const maxAllowed = Math.max(0, maxDue - currentEmpty);
        const clampedValue = Math.max(0, Math.min(value, maxAllowed));
        newItems[index] = { ...newItems[index], [field]: clampedValue };
      }
    } else {
      newItems[index] = { ...newItems[index], [field]: value };
    }

    const cylTypeForPricing = newItems[index].cylinderType;

    if (
      (field === 'cylinderVariantKey' || field === 'cylinderType') &&
      cylTypeForPricing &&
      pricingInfo &&
      pricingInfo.calculation?.endPricePerKg
    ) {
      const cylinderCapacity = getCapacityFromTypeString(cylTypeForPricing);
      if (cylinderCapacity > 0) {
        const calculatedPrice = Math.round(
          pricingInfo.calculation.endPricePerKg * cylinderCapacity,
        );
        newItems[index].originalSoldPrice = calculatedPrice;
      }
    }

    // Calculate buyback credit
    const item = newItems[index];
    if (item.buybackQuantity > 0 && item.remainingKg > 0 && item.originalSoldPrice > 0 && item.cylinderType) {
      const totalKg = getCapacityFromTypeString(item.cylinderType);
      if (totalKg > 0) {
        const remainingPercentage = item.remainingKg / totalKg;
        const buybackRate = item.buybackRate || 0.6;
        const creditPerUnit = item.originalSoldPrice * remainingPercentage * buybackRate;
        newItems[index].buybackCredit = creditPerUnit * item.buybackQuantity;
      }
    } else {
      newItems[index].buybackCredit = 0;
    }

    setReturnItems(newItems);
  };

  // Calculate unified transaction summary
  const getUnifiedTransactionSummary = () => {
    // Delivery totals
    const deliveryTotal = gasItems.reduce((sum, item) => sum + (item.delivered * item.pricePerItem), 0);
    const accessoryTotal = accessoryItems.reduce((sum, item) => sum + item.totalPrice, 0);

    // Return totals
    const totalEmptyReturned = returnItems.reduce((sum, item) => sum + item.emptyReturned, 0);
    const totalBuybackQuantity = returnItems.reduce((sum, item) => sum + item.buybackQuantity, 0);
    const totalBuybackCredit = returnItems.reduce((sum, item) => sum + item.buybackCredit, 0);

    // Cylinder counts
    const totalDelivered = gasItems.reduce((sum, item) => sum + item.delivered, 0);
    const totalReturned = totalEmptyReturned + totalBuybackQuantity;

    // Net calculations. Discount is a whole-rupee reduction of this bill only.
    const grossSaleAmount = deliveryTotal + accessoryTotal;
    const grossRounded = Math.round(grossSaleAmount);
    const discountAmount = grossRounded > 0
      ? Math.min(Math.max(0, Math.round(discountInput || 0)), grossRounded)
      : 0;
    const netAmount = Math.round(grossSaleAmount - totalBuybackCredit - discountAmount);
    const balanceImpact = netAmount - salePaymentAmount; // Positive = customer owes, negative = overpaid

    // Check what sections have data
    const hasDelivery = gasItems.some(item => item.delivered > 0);
    const hasAccessories = accessoryItems.some(item => item.quantity > 0);
    const hasReturns = returnItems.some(item => item.emptyReturned > 0 || item.buybackQuantity > 0);
    const hasPayment = salePaymentAmount > 0;

    return {
      deliveryTotal,
      accessoryTotal,
      grossSaleAmount,
      discountAmount,
      totalEmptyReturned,
      totalBuybackQuantity,
      totalBuybackCredit,
      totalDelivered,
      totalReturned,
      netAmount,
      paymentReceived: salePaymentAmount,
      balanceImpact,
      hasDelivery,
      hasAccessories,
      hasReturns,
      hasPayment
    };
  };

  // Positive ledger = customer owes us; negative ledger = customer credit.
  const getCustomerOutstandingOwed = () => {
    if (customer) return Math.max(0, Math.round(Number(customer.ledgerBalance) || 0));
    if (summary) return Math.max(0, Math.round(-(summary.netBalance) || 0));
    return 0;
  };

  const getMaxAllowedPayment = (txnSummary = getUnifiedTransactionSummary()) => {
    const hasSaleCharges = txnSummary.hasDelivery || txnSummary.hasAccessories;
    if (hasSaleCharges) {
      return Math.max(0, Math.round(txnSummary.netAmount));
    }
    // For payment-only transactions or returns, this is the outstanding amount used by the quick-pay button.
    return getCustomerOutstandingOwed();
  };

  const isPaymentOnlyTransaction = (txnSummary = getUnifiedTransactionSummary()) =>
    !txnSummary.hasDelivery && !txnSummary.hasAccessories && !txnSummary.hasReturns;

  const isPaymentOverLimit = (_txnSummary = getUnifiedTransactionSummary()) => false;

  // Auto-sync payment amount when transaction details change (if enabled)
  useEffect(() => {
    if (isAutoPayment) {
      const txnSummary = getUnifiedTransactionSummary();
      setSalePaymentAmount(Math.max(0, Math.round(txnSummary.netAmount)));
    }
  }, [gasItems, returnItems, accessoryItems, discountInput, isAutoPayment]);

  // Reset unified form
  const resetUnifiedForm = () => {
    setGasItems([{ cylinderVariantKey: '', cylinderType: '', delivered: 0, pricePerItem: 0, costPrice: 0, emptyReturned: 0, remainingDue: 0, remainingKg: 0, originalSoldPrice: 0, buybackRate: 0.6, buybackPricePerItem: 0, buybackTotal: 0 }]);
    setReturnItems([{ cylinderVariantKey: '', cylinderType: '', emptyReturned: 0, buybackQuantity: 0, remainingKg: 0, originalSoldPrice: 0, buybackRate: 0.6, buybackCredit: 0 }]);
    setAccessoryItems([]);
    setSalePaymentAmount(0);
    setDiscountInput(0);
    setIsAutoPayment(false);
    setSalePaymentMethod('CASH');
    setSalePaymentReference('');
    setDeliveryExpanded(true);
    setReturnsExpanded(false);
    setAccessoriesExpanded(false);
    setPaymentExpanded(false);
    setError(null);
    setHasAccessoryErrors(false);
    clearAllValidationErrors();
  };

  const handleTransactionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isSubmittingRef.current || submittingTransaction) {
      return;
    }
    isSubmittingRef.current = true;
    setSubmittingTransaction(true);

    try {
      // Check for cylinder validation errors and scroll to first invalid item
      if (firstInvalidCylinderIndex !== null) {
        scrollToInvalidCylinderItem();
        return;
      }

      // Check for inventory validation errors and scroll to first invalid item
      if (hasInventoryErrors) {
        scrollToInvalidInventoryItem();
        return;
      }

      // Get the unified transaction summary
      const summary = getUnifiedTransactionSummary();

      // Validate that there is at least something in the transaction
      const hasAnyData = summary.hasDelivery || summary.hasAccessories || summary.hasReturns || summary.hasPayment;

      if (!hasAnyData) {
        setError('Please add at least one item or action before creating a transaction.');
        return;
      }

      if (salePaymentAmount < 0) {
        setError('Payment amount cannot be negative.');
        return;
      }

      // Prepare gas items for delivery (sales)
      const deliveryGasItems = gasItems.filter(item => item.delivered > 0).map(item => ({
        cylinderType: item.cylinderType,
        cylinderVariantKey: item.cylinderVariantKey || undefined,
        delivered: item.delivered,
        pricePerItem: item.pricePerItem,
        costPrice: item.costPrice || 0,
        emptyReturned: 0, // Delivery only
      }));

      // Prepare return items - SEPARATE items for empty returns and buyback
      // This ensures proper tracking: empty returns have no credit, buyback has credit
      const returnGasItems: any[] = [];

      // Validate return items have cylinder type selected
      for (let index = 0; index < returnItems.length; index++) {
        const item = returnItems[index];

        const cylinderSelected =
          !!(item.cylinderVariantKey?.trim()) || !!(item.cylinderType?.trim());

        // Check for empty return without cylinder type
        if (item.emptyReturned > 0 && !cylinderSelected) {
          setError(`Please select a cylinder type for return item ${index + 1} in the Cylinders Returned section.`);
          // Expand the returns section so user can see the issue
          setReturnsExpanded(true);
          // Scroll to error message after a brief delay
          setTimeout(() => {
            const errorElement = document.querySelector('.bg-red-50.border-l-4');
            if (errorElement) {
              errorElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }, 100);
          return;
        }

        // Check for buyback without cylinder type
        if (item.buybackQuantity > 0 && !cylinderSelected) {
          setError(`Please select a cylinder type for buyback item ${index + 1} in the Cylinders buyback section.`);
          // Expand the returns section so user can see the issue
          setReturnsExpanded(true);
          // Scroll to error message after a brief delay
          setTimeout(() => {
            const errorElement = document.querySelector('.bg-red-50.border-l-4');
            if (errorElement) {
              errorElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }, 100);
          return;
        }

        if (!cylinderSelected) {
          continue;
        }

        // Add EMPTY RETURN item (no remaining gas, no credit)
        if (item.emptyReturned > 0) {
          returnGasItems.push({
            cylinderType: item.cylinderType,
            cylinderVariantKey: item.cylinderVariantKey || undefined,
            delivered: 0,
            emptyReturned: item.emptyReturned,
            pricePerItem: 0,
            // No buyback fields for empty returns
            remainingKg: 0,
            originalSoldPrice: 0,
            buybackRate: 0,
            buybackTotal: 0,
            isBuyback: false,
          });
        }

        // Add BUYBACK item (has remaining gas and credit)
        if (item.buybackQuantity > 0) {
          returnGasItems.push({
            cylinderType: item.cylinderType,
            cylinderVariantKey: item.cylinderVariantKey || undefined,
            delivered: 0,
            emptyReturned: item.buybackQuantity, // Backend uses emptyReturned for cylinder dues
            pricePerItem: 0,
            // Buyback-specific fields
            remainingKg: item.remainingKg,
            originalSoldPrice: item.originalSoldPrice,
            buybackRate: item.buybackRate,
            buybackTotal: item.buybackCredit,
            isBuyback: true,
          });
        }
      }

      // Combine all gas items
      const allGasItems = [...deliveryGasItems, ...returnGasItems];

      console.log(`Processing unified transaction: ${deliveryGasItems.length} delivery items, ${returnGasItems.length} return items`);

      // Determine effective transaction type for backend
      // Priority: If has delivery → SALE (backend handles everything in SALE)
      // If only payment → PAYMENT
      // If only returns → RETURN_EMPTY or BUYBACK
      let effectiveTransactionType: string = 'SALE';
      if (!summary.hasDelivery && !summary.hasAccessories) {
        if (summary.hasPayment && !summary.hasReturns) {
          effectiveTransactionType = 'PAYMENT';
        } else if (summary.hasReturns && summary.totalBuybackCredit > 0) {
          effectiveTransactionType = 'BUYBACK';
        } else if (summary.hasReturns) {
          effectiveTransactionType = 'RETURN_EMPTY';
        } else if (summary.hasPayment) {
          effectiveTransactionType = 'PAYMENT';
        }
      }

      // Calculate total amount based on what's in the transaction
      const totalAmount = effectiveTransactionType === 'PAYMENT'
        ? salePaymentAmount
        : effectiveTransactionType === 'BUYBACK'
          ? summary.totalBuybackCredit
          : summary.netAmount;

      // Check if this is a fully paid transaction
      const isFullyPaid = salePaymentAmount > 0 && Math.abs(salePaymentAmount - summary.netAmount) < 0.01;

      // Build notes based on what's in the transaction
      let notes = '';
      const noteParts = [];
      if (summary.hasDelivery) noteParts.push(`${summary.totalDelivered} cylinders delivered`);
      if (summary.totalEmptyReturned > 0) noteParts.push(`${summary.totalEmptyReturned} empty returned`);
      if (summary.totalBuybackQuantity > 0) noteParts.push(`${summary.totalBuybackQuantity} buyback (${formatCurrency(summary.totalBuybackCredit)} credit)`);
      if (summary.hasAccessories) noteParts.push(`accessories sold`);
      if (summary.discountAmount > 0) noteParts.push(`${formatCurrency(summary.discountAmount)} discount`);
      if (summary.hasPayment) noteParts.push(`${formatCurrency(salePaymentAmount)} payment received via ${salePaymentMethod}`);
      notes = noteParts.join(' • ');

      const trimmedRef = salePaymentReference.trim();
      const saleReference =
        trimmedRef && trimmedRef !== OPENING_DUES_REF
          ? trimmedRef
          : salePaymentAmount > 0
            ? 'Payment'
            : null;

      const transactionData = {
        transactionType: effectiveTransactionType,
        customerId,
        date: transactionDate,
        time: combineLocalDateAndTime(transactionDate, transactionTime).toISOString(),
        totalAmount,
        discountAmount: effectiveTransactionType === 'SALE' ? summary.discountAmount : 0,
        // Payment info
        paidAmount: salePaymentAmount > 0 ? salePaymentAmount : undefined,
        paymentMethod: salePaymentAmount > 0 ? salePaymentMethod : undefined,
        // Bill-level reference (paper register / check #). Keep even when unpaid.
        paymentReference: saleReference,
        notes,
        // Combined gas items (delivery + returns)
        gasItems: effectiveTransactionType === 'PAYMENT' ? [] : allGasItems,
        // Accessories
        accessoryItems: effectiveTransactionType === 'PAYMENT' ? [] : accessoryItems.filter(item => item.quantity > 0).map(item => ({
          productName: `${item.category} - ${item.itemType}`,
          category: item.category,
          quantity: item.quantity,
          pricePerItem: item.pricePerItem,
          totalPrice: item.totalPrice,
          cylinderType: null,
          isVaporizer: item.isVaporizer,
          usagePrice: item.usagePrice,
          sellingPrice: item.sellingPrice,
          costPerPiece: item.costPerPiece
        })),
        // Unified transaction metadata
        isUnifiedTransaction: true,
        unifiedSummary: {
          deliveryTotal: summary.deliveryTotal,
          accessoryTotal: summary.accessoryTotal,
          buybackCredit: summary.totalBuybackCredit,
          netAmount: summary.netAmount,
          paymentReceived: summary.paymentReceived,
          balanceImpact: summary.balanceImpact,
          totalDelivered: summary.totalDelivered,
          totalReturned: summary.totalReturned,
        }
      };

      console.log('Submitting unified transaction:', transactionData);

      const response = await fetch('/api/customers/b2b/transactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(transactionData),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to create transaction');
      }

      const result = await response.json();
      console.log('Transaction created successfully:', result);

      // Reset form and refresh data
      setShowTransactionForm(false);
      resetUnifiedForm();

      // Refresh customer data and cylinder dues atomically
      await fetchCustomerLedger({ forceDues: true });

      alert('Transaction created successfully!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create transaction');
    } finally {
      isSubmittingRef.current = false;
      setSubmittingTransaction(false);
    }
  };

  // ----- Opening balances (customer setup) ----------------------------------
  // Opening entries are normal transactions tagged via their notes.
  // Both SUPER_ADMIN and ADMIN always see both "Add Balance" and "Add Cylinder Dues" buttons.
  const isAuthorizedAdmin =
    session?.user?.role === 'SUPER_ADMIN' || session?.user?.role === 'ADMIN';
  const isDeliveryGuy = session?.user?.role === 'DELIVERY_GUY';
  const showAddBalanceButton = !!customer && isAuthorizedAdmin;
  const showAddDuesButton = !!customer && isAuthorizedAdmin;
  const showBalanceDiscountButton =
    !!customer && isAuthorizedAdmin && getCustomerOutstandingOwed() > 0;

  const refreshAfterOpeningEntry = async () => {
    await fetchCustomerLedger({ forceDues: true });
  };

  const handleOpeningBalanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(openingBalanceAmount);
    if (!amount || amount <= 0) {
      setError('Please enter a valid opening balance amount greater than 0.');
      return;
    }
    if (!openingBalanceDate) {
      setError('Please select a date for the opening balance.');
      return;
    }

    setSubmittingOpeningBalance(true);
    setError(null);
    try {
      // OWES  -> SALE (unpaid) increases ledgerBalance -> "Customer owes you"
      // CREDIT-> CREDIT_NOTE decreases ledgerBalance   -> "Customer has credit"
      const payload = {
        transactionType: openingBalanceDirection === 'OWES' ? 'SALE' : 'CREDIT_NOTE',
        customerId,
        date: openingBalanceDate,
        time: combineLocalDateAndTime(openingBalanceDate, openingBalanceTime).toISOString(),
        totalAmount: amount,
        ...(openingBalanceDirection === 'OWES' ? { paidAmount: 0, paymentMethod: 'CASH' } : {}),
        notes: OPENING_BALANCE_NOTE,
        gasItems: [],
        accessoryItems: [],
      };

      const response = await fetch('/api/customers/b2b/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to add opening balance');
      }

      setShowOpeningBalanceModal(false);
      setOpeningBalanceAmount('');
      setOpeningBalanceDirection('OWES');
      setOpeningBalanceDate(todayLocalDate());
      setOpeningBalanceTime(new Date().toTimeString().slice(0, 5));
      await refreshAfterOpeningEntry();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add opening balance');
    } finally {
      setSubmittingOpeningBalance(false);
    }
  };

  const handleBalanceDiscountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const outstanding = getCustomerOutstandingOwed();
    const amount = Math.round(parseFloat(balanceDiscountAmount));
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Please enter a discount amount of at least Rs 1.');
      return;
    }
    if (outstanding <= 0) {
      setError('Discount can only be given when the customer owes a balance.');
      return;
    }
    if (amount > outstanding) {
      setError(`Discount cannot be more than the outstanding balance of ${formatCurrency(outstanding)}.`);
      return;
    }
    if (!balanceDiscountDate) {
      setError('Please select a date for the discount.');
      return;
    }

    setSubmittingBalanceDiscount(true);
    setError(null);
    try {
      const payload = {
        transactionType: 'ADJUSTMENT',
        customerId,
        date: balanceDiscountDate,
        time: combineLocalDateAndTime(balanceDiscountDate, balanceDiscountTime).toISOString(),
        totalAmount: amount,
        notes: balanceDiscountNotes(balanceDiscountReason),
        paymentReference: BALANCE_DISCOUNT_REF,
        gasItems: [],
        accessoryItems: [],
      };

      const response = await fetch('/api/customers/b2b/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || errorData.details || 'Failed to record balance discount');
      }

      setShowBalanceDiscountModal(false);
      setBalanceDiscountAmount('');
      setBalanceDiscountReason('');
      setBalanceDiscountDate(todayLocalDate());
      setBalanceDiscountTime(new Date().toTimeString().slice(0, 5));
      await refreshAfterOpeningEntry();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record balance discount');
    } finally {
      setSubmittingBalanceDiscount(false);
    }
  };

  const handleOpeningDuesSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Build gas items from selected rows (no charge — these only record holdings)
    const selected = openingDuesRows.filter((r) => r.variantKey && r.quantity > 0);
    if (selected.length === 0) {
      setError('Please select at least one cylinder type and quantity.');
      return;
    }
    if (!openingDuesDate) {
      setError('Please select a date for cylinder dues.');
      return;
    }

    // Validate against available FULL stock
    for (const row of selected) {
      const stat = availableCylinderTypes.find((s) => s.variantKey === row.variantKey);
      const available = stat?.full ?? 0;
      if (row.quantity > available) {
        setError(
          `Only ${available} full ${stat?.type || 'cylinder'} available in inventory, but ${row.quantity} requested.`,
        );
        return;
      }
    }

    setSubmittingOpeningDues(true);
    setError(null);
    try {
      const gasItems = selected.map((row) => {
        const stat = availableCylinderTypes.find((s) => s.variantKey === row.variantKey);
        return {
          cylinderType: stat?.typeEnum || '',
          cylinderVariantKey: row.variantKey,
          delivered: row.quantity,
          pricePerItem: 0,
          emptyReturned: 0,
        };
      });

      const payload = {
        transactionType: 'SALE',
        customerId,
        date: openingDuesDate,
        time: combineLocalDateAndTime(openingDuesDate, openingDuesTime).toISOString(),
        totalAmount: 0,
        notes: OPENING_DUES_NOTE,
        paymentReference: OPENING_DUES_REF,
        gasItems,
        accessoryItems: [],
      };

      const response = await fetch('/api/customers/b2b/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to add cylinder dues');
      }

      setShowOpeningDuesModal(false);
      setOpeningDuesRows([{ variantKey: '', quantity: 0 }]);
      setOpeningDuesDate(todayLocalDate());
      setOpeningDuesTime(new Date().toTimeString().slice(0, 5));
      await refreshAfterOpeningEntry();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add cylinder dues');
    } finally {
      setSubmittingOpeningDues(false);
    }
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
      const response = await fetch(`/api/customers/b2b/${customerId}/clear-records`, {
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
      await fetchCustomerLedger({ forceDues: true });

      alert('All customer records cleared successfully. Balances reset to 0 and cylinder holdings returned to inventory as EMPTY.');
    } catch (err) {
      setClearRecordsError(err instanceof Error ? err.message : 'Failed to clear customer records');
    } finally {
      setClearingRecords(false);
    }
  };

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
      const response = await fetch(
        `/api/customers/b2b/transactions/${selectedTransaction.id}/undo`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reason }),
        }
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to undo transaction');
      }

      setShowUndoModal(false);
      setUndoReason('');
      setUndoError(null);
      setShowTransactionDetail(false);
      setSelectedTransaction(null);
      await fetchCustomerLedger({ forceDues: true });
    } catch (err) {
      console.error('Error undoing transaction:', err);
      setUndoError(
        err instanceof Error ? err.message : 'Failed to undo transaction. Please try again.'
      );
    } finally {
      setUndoingTransaction(false);
    }
  };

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
          <Button
            onClick={() => router.push('/customers/b2b')}
            className="mt-4 h-9 w-9 p-0"
            aria-label="Back"
          >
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
          onClick={() => router.push('/customers/b2b')}
          className="flex items-center justify-center h-9 w-9 p-0 shrink-0"
          aria-label="Back"
        >
          <ArrowLeftIcon className="w-4 h-4" />
        </Button>
        <div className="flex-1">
          <h1 className="text-3xl font-bold text-gray-900 flex items-center">
            <BuildingOfficeIcon className="w-8 h-8 mr-3 text-blue-600" />
            {customer.name}
          </h1>
          <p className="mt-2 text-gray-600 font-medium">
            Net Balance & Transaction History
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
              <Button
                variant="outline"
                size="sm"
                onClick={() => setError(null)}
                className="ml-auto"
              >
                Dismiss
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Customer Info & Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Customer Information */}
        <Card className="lg:col-span-2 border-0 shadow-sm bg-white/80 backdrop-blur-sm">
          <CardHeader className="py-3 px-4 pb-0">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base font-semibold text-gray-900">Customer Information</CardTitle>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleModalOpen}
                  className="text-xs font-medium h-7 px-2"
                >
                  Edit Margin Category
                </Button>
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
            </div>
          </CardHeader>
          <CardContent className="space-y-4 p-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 border-b border-gray-100 pb-3">
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Contact Person</p>
                <p className="text-sm font-bold text-gray-900">{customer.contactPerson}</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Phone Number</p>
                <p className="text-sm font-bold text-gray-900">{customer.phone}</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Payment Terms</p>
                <p className="text-sm font-bold text-gray-900">{customer.paymentTermsDays} Days</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Margin Strategy</p>
                <p className="text-sm font-bold text-gray-900">
                  {customer.marginCategory ?
                    `${customer.marginCategory.name}` :
                    'Standard Pricing'
                  }
                </p>
              </div>
              <div className="md:col-span-2 space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Email Address</p>
                <p className="text-sm font-bold text-gray-900">{customer.email || 'N/A'}</p>
              </div>
              <div className="md:col-span-2 space-y-0.5">
                <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Operational Address</p>
                <p className="text-sm font-bold text-gray-900 font-medium group-hover:text-blue-600 transition-colors">
                  {customer.address || 'No address provided'}
                </p>
              </div>
              {customer.notes && (
                <div className="md:col-span-2 space-y-0.5 pt-1">
                  <p className="text-[9px] font-bold text-indigo-400 uppercase tracking-widest">Administrative Notes</p>
                  <p className="text-xs font-medium text-gray-600 italic bg-gray-50 p-1.5 rounded-md border-l-2 border-indigo-200">
                    {customer.notes}
                  </p>
                </div>
              )}
            </div>

            {/* Robust Buyback Analytics Section */}
            {(() => {
              const buybackData = cylinderDues.filter(d => (d.buybackWeight || 0) > 0 || (d.buybackCredit || 0) > 0);
              if (buybackData.length === 0) return null;

              return (
                <div className="pt-1 animate-in fade-in slide-in-from-bottom-2 duration-500">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-[11px] font-extrabold text-indigo-700 uppercase tracking-[0.2em] flex items-center gap-2">
                      <div className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
                      Buyback Analytics Summary
                    </h4>
                    {(dateFilter.startDate || dateFilter.endDate) && (
                      <span className="text-[9px] font-medium bg-indigo-50 text-indigo-600 px-2 py-0.5 rounded-full border border-indigo-100">
                        Period Data
                      </span>
                    )}
                  </div>

                  {/* Ultra-Compact Metric Cards */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-gradient-to-br from-white to-indigo-50/20 border border-indigo-100 rounded-lg p-2 shadow-sm hover:shadow-md transition-all relative overflow-hidden group flex flex-col items-center justify-center min-h-[65px]">
                      <div className="absolute top-0 right-0 p-1.5 opacity-5 group-hover:scale-110 transition-transform">
                        <ArrowPathIcon className="w-6 h-6 text-indigo-600" />
                      </div>
                      <p className="text-[8px] font-bold text-gray-400 uppercase tracking-widest mb-0.5 text-center px-1">Total Gas Bought Back</p>
                      <div className="flex items-baseline gap-1 justify-center">
                        <span className="text-lg font-black text-indigo-700 tracking-tight">
                          {buybackData.reduce((sum, d) => sum + (d.buybackWeight || 0), 0).toFixed(2)}
                        </span>
                        <span className="text-[9px] font-extrabold text-indigo-400 uppercase tracking-tighter">kg</span>
                      </div>
                    </div>

                    <div className="bg-gradient-to-br from-white to-emerald-50/20 border border-emerald-100 rounded-lg p-2 shadow-sm hover:shadow-md transition-all relative overflow-hidden group flex flex-col items-center justify-center min-h-[65px]">
                      <div className="absolute top-0 right-0 p-1.5 opacity-5 group-hover:scale-110 transition-transform">
                        <span className="text-lg font-black text-emerald-600">Rs</span>
                      </div>
                      <p className="text-[8px] font-bold text-gray-400 uppercase tracking-widest mb-0.5 text-center px-1">Buyback Credits</p>
                      <div className="flex items-baseline gap-1 justify-center">
                        <span className="text-lg font-black text-emerald-600 tracking-tight">
                          {Math.round(buybackData.reduce((sum, d) => sum + (d.buybackCredit || 0), 0)).toLocaleString('en-PK')}
                        </span>
                        <span className="text-[9px] font-extrabold text-emerald-400 uppercase tracking-tighter">Rs</span>
                      </div>
                    </div>
                  </div>

                  <p className="mt-3 text-[10px] text-gray-400 italic text-right font-medium">
                    * Cumulative gas buyback activity summary for this client.
                  </p>
                </div>
              );
            })()}
          </CardContent>
        </Card>

        {/* Account Summary & Quick Actions */}
        <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm h-full">
          <CardHeader className="py-3 px-4 pb-0 flex flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle className="text-base font-semibold text-gray-900">Account Summary</CardTitle>
            {(dateFilter.startDate || dateFilter.endDate) && (
              <span className="text-[10px] font-medium bg-indigo-50 text-indigo-600 px-2 py-0.5 rounded-full border border-indigo-100 whitespace-nowrap">
                {dateFilter.startDate && dateFilter.endDate
                  ? `${formatFilterDateShort(dateFilter.startDate)} – ${formatFilterDateShort(dateFilter.endDate)}`
                  : dateFilter.startDate
                    ? `From ${formatFilterDateShort(dateFilter.startDate)}`
                    : `Up to ${formatFilterDateShort(dateFilter.endDate)}`}
              </span>
            )}
          </CardHeader>
          <CardContent className="space-y-4 p-4">
            {/* Net Balance / Closing Balance */}
            <div className="text-center py-1">
              <p className="text-xs font-medium text-gray-500">
                {dateFilter.endDate
                  ? `Closing Balance (as of ${formatFilterDateShort(dateFilter.endDate)})`
                  : dateFilter.startDate
                    ? 'Closing Balance'
                    : 'Net Balance'}
              </p>
              {customer && (
                <>
                  {(() => {
                    // Calculate net balance: negative when customer owes
                    const rawNet = summary ? summary.netBalance : -(customer.ledgerBalance || 0);
                    const netBalance = Math.round(rawNet) === 0 ? 0 : rawNet;
                    return (
                      <>
                        <p className={`text-2xl font-bold flex items-center justify-center transition-opacity duration-150 ${isRefreshing ? 'opacity-65' : 'opacity-100'} ${netBalance < 0 ? 'text-red-600' :
                          netBalance > 0 ? 'text-green-600' : 'text-gray-900'
                          }`}>
                          <CurrencyDollarIcon className="w-5 h-5 mr-1.5" />
                          {formatCurrency(netBalance)}
                        </p>
                        <p className="text-[10px] text-gray-500 mt-0.5">
                          {netBalance < 0 ? 'Customer owes you' :
                            netBalance > 0 ? 'Customer has credit' :
                              'Balance settled'}
                        </p>
                      </>
                    );
                  })()}
                </>
              )}
              {(showAddBalanceButton || showBalanceDiscountButton) && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                  {showAddBalanceButton && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setError(null);
                        setOpeningBalanceAmount('');
                        setOpeningBalanceDirection('OWES');
                        setOpeningBalanceDate(todayLocalDate());
                        setOpeningBalanceTime(new Date().toTimeString().slice(0, 5));
                        setShowOpeningBalanceModal(true);
                      }}
                      className="h-7 text-[11px] px-3 border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                    >
                      <PlusIcon className="w-3.5 h-3.5 mr-1" />
                      Add Balance
                    </Button>
                  )}
                  {showBalanceDiscountButton && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setError(null);
                        setBalanceDiscountAmount('');
                        setBalanceDiscountReason('');
                        setBalanceDiscountDate(todayLocalDate());
                        setBalanceDiscountTime(new Date().toTimeString().slice(0, 5));
                        setShowBalanceDiscountModal(true);
                      }}
                      className="h-7 text-[11px] px-3 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                    >
                      <TagIcon className="w-3.5 h-3.5 mr-1" />
                      Give Discount
                    </Button>
                  )}
                </div>
              )}
            </div>


            {/* Opening Balance, Total In, Total Out, Period Net Change & Profit */}
            {summary && summary.totalIn !== undefined && summary.totalOut !== undefined && (
              <div className={`space-y-2 pt-3 border-t border-gray-100 transition-opacity duration-150 ${isRefreshing ? 'opacity-65' : 'opacity-100'}`}>
                {summary.hasStartDate && summary.openingBalance !== undefined && (
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-medium text-gray-600">Opening Balance (B/F)</span>
                    <span className={`text-sm font-semibold ${summary.openingBalance < 0 ? 'text-red-600' : summary.openingBalance > 0 ? 'text-green-600' : 'text-gray-900'}`}>
                      {formatCurrency(summary.openingBalance)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-xs font-medium text-gray-600">Total In (+)</span>
                  <span className="text-sm font-semibold text-green-600">
                    {formatCurrency(summary.totalIn)}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs font-medium text-gray-600">Total Out (-)</span>
                  <span className="text-sm font-semibold text-red-600">
                    {formatCurrency(summary.totalOut)}
                  </span>
                </div>
                {summary.hasStartDate && summary.periodNetChange !== undefined && (
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-medium text-gray-600">Period Net Change</span>
                    <span className={`text-sm font-semibold ${summary.periodNetChange < 0 ? 'text-red-600' : summary.periodNetChange > 0 ? 'text-green-600' : 'text-gray-900'}`}>
                      {summary.periodNetChange > 0 ? '+' : ''}
                      {formatCurrency(summary.periodNetChange)}
                    </span>
                  </div>
                )}
                {summary.totalProfit !== undefined && session?.user?.role === 'SUPER_ADMIN' && (
                  <div className="flex justify-between items-center pt-2 border-t border-gray-100">
                    <span className="text-xs font-medium text-green-600">Total profit</span>
                    <span className="text-sm font-semibold text-green-600">
                      {formatCurrency(summary.totalProfit)}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Cylinders Due */}
            <div className="pt-2 border-t border-gray-100">
              <p className="text-xs font-medium text-gray-500 mb-2">
                {dateFilter.endDate
                  ? `Cylinders Held (as of ${formatFilterDateShort(dateFilter.endDate)})`
                  : 'Remaining Cylinders Due'}
              </p>
              {(() => {
                if (loadingCylinderDues && !hasLoadedCylinderDues) {
                  return <div className="text-xs text-gray-500">Loading...</div>;
                }
                const activeDues =
                  dateFilter.endDate && periodCylinderDues !== null
                    ? periodCylinderDues
                    : cylinderDues;
                // Hide buyback-history-only entries (count === 0) so a fully cleared
                // customer shows "No cylinders due" instead of a generic 0-quantity row.
                const visibleDues = activeDues.filter((due) => due.count > 0);
                if (visibleDues.length === 0) {
                  return <div className="text-xs text-gray-500">No cylinders due</div>;
                }
                return (
                  <div className={`space-y-1.5 transition-opacity duration-150 ${isRefreshing ? 'opacity-65' : 'opacity-100'}`}>
                    {visibleDues.map((due) => (
                      <div key={due.variantKey || due.displayName} className="flex justify-between items-center">
                        <span className="text-sm text-gray-700">{due.displayName}</span>
                        <Badge variant="destructive" className="h-6 text-[12px] px-2">
                          {due.count}
                        </Badge>
                      </div>
                    ))}
                  </div>
                );
              })()}
              {showAddDuesButton && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setError(null);
                    setOpeningDuesRows([{ variantKey: '', quantity: 0 }]);
                    setOpeningDuesDate(todayLocalDate());
                    setOpeningDuesTime(new Date().toTimeString().slice(0, 5));
                    setShowOpeningDuesModal(true);
                  }}
                  className="mt-2 h-7 text-[11px] px-3 border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                >
                  <CubeIcon className="w-3.5 h-3.5 mr-1" />
                  Add Cylinder Dues
                </Button>
              )}
            </div>

            {/* Quick Actions - Unified Transaction */}
            <div
              className="space-y-2 pt-1"
              title={isDeliveryGuy ? 'Delivery staff can view customers but cannot record transactions' : undefined}
            >
              <Button
                type="button"
                size="sm"
                disabled={isDeliveryGuy}
                onClick={() => {
                  setTransactionType('UNIFIED');
                  resetUnifiedForm();
                  setTransactionDate(todayLocalDate());
                  setTransactionTime(nowLocalTime());
                  setShowTransactionForm(true);
                }}
                className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md h-9"
              >
                <PlusIcon className="w-4 h-4 mr-2" />
                New Transaction
              </Button>
              <p className="text-[10px] text-gray-500 text-center">
                {isDeliveryGuy
                  ? 'Delivery staff can view this customer but cannot record transactions'
                  : 'Sale, Payment, Buyback & Returns in one transaction'}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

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
                  <li>All transaction history, line items, and ledger entries will be <strong>permanently deleted</strong>.</li>
                  <li className="text-red-600 font-semibold">
                    Removing these records will cause discrepancies in all dashboards, financial revenue/profit cards, wallets &amp; bank ledgers, and closing reports.
                  </li>
                  <li>Net balance, cylinder dues, and bill sequence will <strong>reset to 0</strong>.</li>
                  <li>Any cylinders currently held by this customer will be <strong>returned to inventory as EMPTY</strong>.</li>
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

      {/* Opening Balance Modal (new-customer setup) */}
      {showOpeningBalanceModal && (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
          <div className="relative top-16 mx-auto p-0 border-0 w-11/12 max-w-md shadow-2xl rounded-xl bg-white overflow-hidden">
            <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-gray-900">Add Opening Balance</h3>
                <p className="text-sm text-gray-500">Set the starting balance carried over for this customer</p>
              </div>
              <button
                type="button"
                onClick={() => setShowOpeningBalanceModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <XMarkIcon className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleOpeningBalanceSubmit} className="p-6 space-y-4">
              {error && (
                <div className="p-3 bg-red-50 border-l-4 border-red-500 rounded-lg">
                  <p className="text-sm font-medium text-red-800">{error}</p>
                </div>
              )}

              {/* Date and Time Row */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Date</label>
                  <Input
                    type="date"
                    value={openingBalanceDate}
                    onChange={(e) => setOpeningBalanceDate(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Time</label>
                  <Input
                    type="time"
                    value={openingBalanceTime}
                    onChange={(e) => setOpeningBalanceTime(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Balance Type</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOpeningBalanceDirection('OWES')}
                    className={`h-10 rounded-lg border text-sm font-medium transition-colors ${openingBalanceDirection === 'OWES'
                      ? 'border-red-500 bg-red-50 text-red-700'
                      : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}
                  >
                    Customer owes you
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpeningBalanceDirection('CREDIT')}
                    className={`h-10 rounded-lg border text-sm font-medium transition-colors ${openingBalanceDirection === 'CREDIT'
                      ? 'border-green-500 bg-green-50 text-green-700'
                      : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}
                  >
                    Customer has credit
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Amount (Rs)</label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={openingBalanceAmount}
                  onChange={(e) => setOpeningBalanceAmount(e.target.value)}
                  placeholder="Enter opening balance amount"
                  autoFocus
                />
                <p className="mt-1.5 text-[11px] text-gray-500">
                  Recorded as an opening entry in the ledger. The net balance updates exactly like any other transaction.
                </p>
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-gray-200">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowOpeningBalanceModal(false)}
                  className="px-6 h-9 text-sm"
                  disabled={submittingOpeningBalance}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="px-6 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 h-9 text-sm"
                  disabled={submittingOpeningBalance}
                >
                  {submittingOpeningBalance ? 'Saving...' : 'Save Opening Balance'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Balance discount on outstanding AR */}
      {showBalanceDiscountModal && (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
          <div className="relative top-16 mx-auto p-0 border-0 w-11/12 max-w-md shadow-2xl rounded-xl bg-white overflow-hidden">
            <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-gray-900">Give Balance Discount</h3>
                <p className="text-sm text-gray-500">Reduce what this customer owes. Recorded in the ledger and can be undone.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowBalanceDiscountModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <XMarkIcon className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleBalanceDiscountSubmit} className="p-6 space-y-4">
              {error && (
                <div className="p-3 bg-red-50 border-l-4 border-red-500 rounded-lg">
                  <p className="text-sm font-medium text-red-800">{error}</p>
                </div>
              )}

              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900">
                Outstanding owed:{' '}
                <span className="font-semibold">{formatCurrency(getCustomerOutstandingOwed())}</span>
                . This does not change original sale bills, cash received, or sale profit.
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Date</label>
                  <Input
                    type="date"
                    value={balanceDiscountDate}
                    onChange={(e) => setBalanceDiscountDate(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Time</label>
                  <Input
                    type="time"
                    value={balanceDiscountTime}
                    onChange={(e) => setBalanceDiscountTime(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Discount amount (Rs)</label>
                <Input
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={balanceDiscountAmount}
                  onChange={(e) => setBalanceDiscountAmount(e.target.value)}
                  placeholder="Enter discount amount"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setBalanceDiscountAmount(String(getCustomerOutstandingOwed()))}
                  className="mt-1.5 text-[11px] font-medium text-emerald-700 hover:text-emerald-800"
                >
                  Use full outstanding ({formatCurrency(getCustomerOutstandingOwed())})
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1.5">Reason (optional)</label>
                <Input
                  type="text"
                  value={balanceDiscountReason}
                  onChange={(e) => setBalanceDiscountReason(e.target.value)}
                  placeholder="e.g. Goodwill, settlement, old balance"
                  className="h-9 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-gray-200">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowBalanceDiscountModal(false)}
                  className="px-6 h-9 text-sm"
                  disabled={submittingBalanceDiscount}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="px-6 bg-emerald-600 hover:bg-emerald-700 h-9 text-sm"
                  disabled={submittingBalanceDiscount}
                >
                  {submittingBalanceDiscount ? 'Saving...' : 'Save Discount'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Opening Cylinder Dues Modal (new-customer setup) */}
      {showOpeningDuesModal && (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
          <div className="relative top-12 mx-auto p-0 border-0 w-11/12 max-w-lg shadow-2xl rounded-xl bg-white mb-10 overflow-hidden">
            <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-gray-900">Add Cylinder Dues</h3>
                <p className="text-sm text-gray-500">Record cylinders the customer is already holding</p>
              </div>
              <button
                type="button"
                onClick={() => setShowOpeningDuesModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <XMarkIcon className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleOpeningDuesSubmit} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {error && (
                <div className="p-3 bg-red-50 border-l-4 border-red-500 rounded-lg">
                  <p className="text-sm font-medium text-red-800">{error}</p>
                </div>
              )}

              {/* Date and Time Row */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Date</label>
                  <Input
                    type="date"
                    value={openingDuesDate}
                    onChange={(e) => setOpeningDuesDate(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Time</label>
                  <Input
                    type="time"
                    value={openingDuesTime}
                    onChange={(e) => setOpeningDuesTime(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
              </div>

              <p className="text-[11px] text-gray-500">
                Selected cylinders move from <span className="font-medium">Full</span> stock to{' '}
                <span className="font-medium">With Customer</span>. This does not affect the net balance.
              </p>

              <div className="space-y-3">
                {openingDuesRows.map((row, index) => {
                  const selectedStat = availableCylinderTypes.find((s) => s.variantKey === row.variantKey);
                  const availableFull = selectedStat?.full ?? 0;
                  // Variant keys already chosen in other rows (prevent duplicates)
                  const usedKeys = openingDuesRows
                    .filter((_, i) => i !== index)
                    .map((r) => r.variantKey)
                    .filter(Boolean);
                  const options = availableCylinderTypes
                    .filter((s) => !usedKeys.includes(s.variantKey))
                    .map((s) => ({
                      value: s.variantKey,
                      label: `${s.type} — ${s.full} full available`,
                    }));

                  return (
                    <div
                      key={index}
                      className={`grid gap-x-2 gap-y-1 p-3 rounded-lg border border-gray-200 bg-gray-50/60 items-center ${openingDuesRows.length > 1
                        ? 'grid-cols-[minmax(0,1fr)_5.5rem_2.25rem]'
                        : 'grid-cols-[minmax(0,1fr)_5.5rem]'
                        }`}
                    >
                      <label className="text-[11px] font-medium text-gray-600 leading-none">Cylinder Type</label>
                      <label className="text-[11px] font-medium text-gray-600 leading-none">Quantity</label>
                      {openingDuesRows.length > 1 && <span aria-hidden className="block" />}

                      <CustomSelect
                        value={row.variantKey}
                        onChange={(value) => {
                          setOpeningDuesRows((prev) =>
                            prev.map((r, i) => (i === index ? { ...r, variantKey: value, quantity: 0 } : r)),
                          );
                        }}
                        options={options}
                        placeholder={loadingCylinderTypes ? 'Loading...' : 'Select cylinder type'}
                        buttonClassName="!py-0 flex items-center"
                      />
                      <Input
                        type="number"
                        min="0"
                        max={availableFull}
                        value={row.quantity || ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            setOpeningDuesRows((prev) =>
                              prev.map((r, i) => (i === index ? { ...r, quantity: 0 } : r)),
                            );
                            return;
                          }
                          const q = parseInt(raw, 10);
                          if (Number.isNaN(q)) return;
                          const capped = Math.min(availableFull, Math.max(0, q));
                          setOpeningDuesRows((prev) =>
                            prev.map((r, i) => (i === index ? { ...r, quantity: capped } : r)),
                          );
                        }}
                        onBlur={() => {
                          setOpeningDuesRows((prev) =>
                            prev.map((r, i) => {
                              if (i !== index) return r;
                              const max = availableCylinderTypes.find((s) => s.variantKey === r.variantKey)?.full ?? 0;
                              return { ...r, quantity: Math.min(max, Math.max(0, r.quantity || 0)) };
                            }),
                          );
                        }}
                        placeholder="0"
                        disabled={!row.variantKey || availableFull <= 0}
                        className="h-9 w-full"
                      />
                      {openingDuesRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setOpeningDuesRows((prev) => prev.filter((_, i) => i !== index))}
                          className="h-9 w-9 flex items-center justify-center text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          aria-label="Remove row"
                        >
                          <XMarkIcon className="w-5 h-5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {openingDuesRows.length < availableCylinderTypes.length && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOpeningDuesRows((prev) => [...prev, { variantKey: '', quantity: 0 }])}
                  className="h-8 text-xs"
                >
                  <PlusIcon className="w-3.5 h-3.5 mr-1" />
                  Add another cylinder type
                </Button>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-gray-200">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowOpeningDuesModal(false)}
                  className="px-6 h-9 text-sm"
                  disabled={submittingOpeningDues}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="px-6 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 h-9 text-sm"
                  disabled={submittingOpeningDues}
                >
                  {submittingOpeningDues ? 'Saving...' : 'Save Cylinder Dues'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Unified Transaction Form Modal */}
      {showTransactionForm && (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
          <div className="relative top-6 mx-auto p-0 border-0 w-11/12 max-w-3xl shadow-2xl rounded-xl bg-white mb-10 overflow-hidden">
            {/* Header */}
            <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
              <div>
                <h3 className="text-xl font-bold text-gray-900">New Transaction</h3>
                <p className="text-sm text-gray-500">Fill in the sections that apply to this transaction</p>
              </div>
              <button
                type="button"
                disabled={submittingTransaction}
                onClick={() => setShowTransactionForm(false)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <XMarkIcon className="w-6 h-6" />
              </button>
            </div>

            {/* Error Display in Form */}
            {error && (
              <div className="mb-4 p-4 bg-red-50 border-l-4 border-red-500 rounded-lg">
                <div className="flex items-start">
                  <div className="flex-shrink-0">
                    <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                    </svg>
                  </div>
                  <div className="ml-3 flex-1">
                    <p className="text-sm font-medium text-red-800">{error}</p>
                  </div>
                  <div className="ml-auto pl-3">
                    <button
                      type="button"
                      onClick={() => setError(null)}
                      className="inline-flex text-red-400 hover:text-red-600 focus:outline-none"
                    >
                      <XMarkIcon className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            <form onSubmit={handleTransactionSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {/* Date, Time, and bill-level Reference (paid or unpaid) */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Date</label>
                  <Input
                    type="date"
                    value={transactionDate}
                    onChange={(e) => setTransactionDate(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Time</label>
                  <Input
                    type="time"
                    value={transactionTime}
                    onChange={(e) => setTransactionTime(e.target.value)}
                    required
                    className="bg-white h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Reference (Optional)</label>
                  <Input
                    value={salePaymentReference}
                    onChange={(e) => setSalePaymentReference(e.target.value)}
                    placeholder="Page #, Check #, Trans ID..."
                    className="bg-white h-9 text-sm"
                  />
                </div>
              </div>

              {/* ========== SECTION 1: CYLINDERS DELIVERED ========== */}
              <div className={`border rounded-xl overflow-hidden transition-all ${deliveryExpanded ? 'border-green-200 bg-green-50/30' : 'border-gray-200'}`}>
                <button
                  type="button"
                  onClick={() => setDeliveryExpanded(!deliveryExpanded)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${deliveryExpanded ? 'bg-green-100/50' : 'hover:bg-gray-50'}`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${deliveryExpanded ? 'bg-green-600' : 'bg-gray-300'}`}>
                      <CubeIcon className="w-4 h-4 text-white" />
                    </div>
                    <div>
                      <span className="font-semibold text-gray-900">Cylinders Delivered</span>
                      {gasItems.some(item => item.delivered > 0) && (
                        <Badge className="ml-2 bg-green-100 text-green-700 border-green-200">
                          {gasItems.reduce((sum, item) => sum + item.delivered, 0)} cylinders
                        </Badge>
                      )}
                    </div>
                  </div>
                  <svg className={`w-5 h-5 text-gray-500 transition-transform ${deliveryExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {deliveryExpanded && (
                  <div className="p-4 border-t border-green-200">


                    <div className="overflow-x-auto -mx-4 px-4">
                      <table className="w-full min-w-[600px]">
                        <thead>
                          <tr className="border-b border-gray-200 text-xs text-gray-500 uppercase tracking-wider">
                            <th className="text-left py-2 px-2 font-medium w-[35%]">Cylinder Type</th>
                            <th className="text-left py-2 px-2 font-medium w-[15%]">Quantity</th>
                            <th className="text-left py-2 px-2 font-medium w-[20%]">Price/Unit</th>
                            <th className="text-left py-2 px-2 font-medium w-[20%]">Total</th>
                            <th className="text-center py-2 px-2 font-medium w-[10%]"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {gasItems.map((item, index) => {
                            const lookupKey = item.cylinderVariantKey || item.cylinderType;
                            const fullStockCount = getFullStockCount(lookupKey);
                            const isExceedingStock = item.delivered > 0 && fullStockCount > 0 && item.delivered > fullStockCount;

                            return (
                              <tr key={index} id={`cylinder-item-${index}`} className="border-b border-gray-100">
                                <td className="py-2 px-2 align-top">
                                  <div className="relative">
                                    <CustomSelect
                                      value={item.cylinderVariantKey || ''}
                                      onChange={(val) => updateGasItem(index, 'cylinderVariantKey', val)}
                                      placeholder="Select type..."
                                      options={availableCylinderTypes.map((stat) => ({
                                        value: stat.variantKey,
                                        label: stat.type
                                      }))}
                                      className="h-9 text-sm"
                                    />
                                  </div>
                                  {item.cylinderType && (
                                    <div className="text-xs text-gray-500 mt-1">Stock: {fullStockCount} units</div>
                                  )}
                                </td>
                                <td className="py-2 px-2 align-top">
                                  <Input
                                    type="number"
                                    min="0"
                                    value={item.delivered || ''}
                                    onChange={(e) => updateGasItem(index, 'delivered', parseInt(e.target.value) || 0)}
                                    disabled={!item.cylinderType}
                                    className={`w-full px-3 py-1 text-sm border border-gray-300 rounded-md ${isExceedingStock ? 'border-red-500 bg-red-50' : 'bg-white'} ${!item.cylinderType ? 'bg-gray-100' : ''} focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 h-9`}
                                    placeholder="0"
                                  />
                                  {isExceedingStock && <div className="text-xs text-red-600 mt-1">Exceeds stock!</div>}
                                </td>
                                <td className="py-2 px-2 align-top">
                                  <Input
                                    type="number"
                                    min="0"
                                    step="1"
                                    inputMode="numeric"
                                    value={item.pricePerItem || ''}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      updateGasItem(
                                        index,
                                        'pricePerItem',
                                        raw === '' ? 0 : Math.max(0, Math.round(Number(raw)) || 0)
                                      );
                                    }}
                                    onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                    disabled={!item.cylinderType}
                                    title="Defaults from margin pricing; you can adjust the unit price"
                                    className={`w-full px-3 py-1 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 h-9 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield] ${!item.cylinderType ? 'bg-gray-100' : 'bg-white'}`}
                                    placeholder="0"
                                  />
                                  {(item.costPrice ?? 0) > 0 && (
                                    <div className="text-[10px] text-gray-400 mt-0.5">Cost: {item.costPrice}</div>
                                  )}
                                </td>
                                <td className="py-2 px-2 align-top">
                                  <div className="w-full px-3 py-2 text-sm font-semibold text-gray-900 flex items-center">
                                    {formatCurrency(item.delivered * item.pricePerItem)}
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-center align-top">
                                  {gasItems.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => removeGasItemRow(index)}
                                      className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded mt-2"
                                    >
                                      <XMarkIcon className="w-4 h-4" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <Button
                      type="button"
                      onClick={addGasItemRow}
                      variant="outline"
                      size="sm"
                      className="mt-3 h-7 text-xs text-green-700 border-green-300 hover:bg-green-50"
                    >
                      <PlusIcon className="w-3 h-3 mr-1" />
                      Add Cylinder
                    </Button>
                  </div>
                )}
              </div>

              {/* ========== SECTION 2: CYLINDERS RETURNED ========== */}
              <div className={`border rounded-xl overflow-hidden transition-all ${returnsExpanded ? 'border-orange-200 bg-orange-50/30' : 'border-gray-200'}`}>
                <button
                  type="button"
                  onClick={() => setReturnsExpanded(!returnsExpanded)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${returnsExpanded ? 'bg-orange-100/50' : 'hover:bg-gray-50'}`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${returnsExpanded ? 'bg-orange-500' : 'bg-gray-300'}`}>
                      <ArrowPathIcon className="w-4 h-4 text-white" />
                    </div>
                    <div>
                      <span className="font-semibold text-gray-900">Cylinders Returned</span>
                      <span className="text-xs text-gray-500 ml-2">(Empty & Buyback)</span>
                      {returnItems.some(item => item.emptyReturned > 0 || item.buybackQuantity > 0) && (
                        <Badge className="ml-2 bg-orange-100 text-orange-700 border-orange-200">
                          {returnItems.reduce((sum, item) => sum + item.emptyReturned + item.buybackQuantity, 0)} cylinders
                        </Badge>
                      )}
                    </div>
                  </div>
                  <svg className={`w-5 h-5 text-gray-500 transition-transform ${returnsExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {returnsExpanded && (
                  <div className="p-4 border-t border-orange-200">
                    <div className="mb-3 p-3 bg-orange-50 border border-orange-200 rounded-lg text-sm text-orange-800">
                      <strong>Empty Return:</strong> No credit • <strong>Buyback:</strong> Customer gets credit for remaining gas
                    </div>

                    <div className="overflow-x-auto -mx-4 px-4">
                      <table className="w-full min-w-[700px]">
                        <thead>
                          <tr className="border-b border-gray-200 text-xs text-gray-500 uppercase tracking-wider">
                            <th className="text-left py-2 px-2 font-medium">Cylinder Type</th>
                            <th className="text-left py-2 px-2 font-medium">Empty Qty</th>
                            <th className="text-left py-2 px-2 font-medium">Buyback Qty</th>
                            <th className="text-left py-2 px-2 font-medium">Remaining Kg</th>
                            <th className="text-left py-2 px-2 font-medium">Rate %</th>
                            <th className="text-left py-2 px-2 font-medium">Credit</th>
                            <th className="text-center py-2 px-2 font-medium w-16"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {returnItems.map((item, index) => (
                            <tr key={index} className="border-b border-gray-100">
                              <td className="py-2 px-2 align-top">
                                <div className="relative">
                                  <CustomSelect
                                    value={item.cylinderVariantKey || ''}
                                    onChange={(val) => updateReturnItem(index, 'cylinderVariantKey', val)}
                                    placeholder="Select type..."
                                    options={cylinderDues
                                      .filter((due) => due.count > 0)
                                      .map((due) => ({
                                        // Use dues (WITH_CUSTOMER), not inventory stock — types
                                        // still owed by the customer must stay selectable even when
                                        // FULL/EMPTY inventory for that type was removed.
                                        value: due.variantKey || due.cylinderType,
                                        label: due.displayName,
                                      }))}
                                    className="h-9 text-sm"
                                  />
                                </div>
                                {item.cylinderType && (
                                  <div className="text-xs text-gray-500 mt-1">Remaining Due: {getCurrentCylinderDue(item.cylinderVariantKey || item.cylinderType)} units</div>
                                )}
                              </td>
                              <td className="py-2 px-2 align-top">
                                <Input
                                  type="number"
                                  min="0"
                                  value={item.emptyReturned || ''}
                                  onChange={(e) => updateReturnItem(index, 'emptyReturned', parseInt(e.target.value) || 0)}
                                  disabled={!item.cylinderType}
                                  className={`w-16 px-3 py-1 text-sm border border-gray-300 rounded-md ${!item.cylinderType ? 'bg-gray-100' : 'bg-white'} focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 h-9`}
                                  placeholder="0"
                                />
                              </td>
                              <td className="py-2 px-2 align-top">
                                <Input
                                  type="number"
                                  min="0"
                                  value={item.buybackQuantity || ''}
                                  onChange={(e) => updateReturnItem(index, 'buybackQuantity', parseInt(e.target.value) || 0)}
                                  disabled={!item.cylinderType}
                                  className={`w-16 px-3 py-1 text-sm border border-gray-300 rounded-md ${!item.cylinderType ? 'bg-gray-100' : 'bg-white'} focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 h-9`}
                                  placeholder="0"
                                />
                              </td>
                              <td className="py-2 px-2 align-top">
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.1"
                                  value={item.remainingKg || ''}
                                  onChange={(e) => updateReturnItem(index, 'remainingKg', parseFloat(e.target.value) || 0)}
                                  disabled={!item.cylinderType || item.buybackQuantity === 0}
                                  className={`w-20 px-3 py-1 text-sm border border-gray-300 rounded-md ${(!item.cylinderType || item.buybackQuantity === 0) ? 'bg-gray-100' : 'bg-white'} focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 h-9`}
                                  placeholder="0"
                                />
                              </td>
                              <td className="py-2 px-2 align-top">
                                <div className="flex items-center gap-1">
                                  <Input
                                    type="number"
                                    min="50"
                                    max="100"
                                    value={item.buybackRate !== undefined ? Number((item.buybackRate * 100).toFixed(2)) : 60}
                                    onChange={(e) => {
                                      const val = parseFloat(e.target.value) || 0;
                                      const clamped = Math.min(100, val);
                                      updateReturnItem(index, 'buybackRate', clamped / 100);
                                    }}
                                    onBlur={(e) => {
                                      const val = parseFloat(e.target.value) || 0;
                                      if (val < 50) {
                                        updateReturnItem(index, 'buybackRate', 0.5);
                                      }
                                    }}
                                    disabled={!item.cylinderType || item.buybackQuantity === 0}
                                    className={`w-16 px-3 py-1 text-sm text-center border border-gray-300 rounded-md ${(!item.cylinderType || item.buybackQuantity === 0) ? 'bg-gray-100' : 'bg-white'} focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 h-9`}
                                  />
                                  <span className="text-xs text-gray-500">%</span>
                                </div>
                              </td>
                              <td className="py-2 px-2 align-top">
                                <div className={`w-full px-3 py-2 text-sm font-semibold ${item.buybackCredit > 0 ? 'text-green-600' : 'text-gray-400'}`}>
                                  {formatCurrency(item.buybackCredit)}
                                </div>
                              </td>
                              <td className="py-2 px-2 text-center align-top">
                                {returnItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeReturnItemRow(index)}
                                    className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded"
                                  >
                                    <XMarkIcon className="w-4 h-4" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Button
                      type="button"
                      onClick={addReturnItemRow}
                      variant="outline"
                      size="sm"
                      className="mt-3 h-7 text-xs text-orange-700 border-orange-300 hover:bg-orange-50"
                    >
                      <PlusIcon className="w-3 h-3 mr-1" />
                      Add Return
                    </Button>
                  </div>
                )}
              </div>

              {/* ========== SECTION 3: ACCESSORIES ========== */}
              <div className={`border rounded-xl overflow-hidden transition-all ${accessoriesExpanded ? 'border-purple-200 bg-purple-50/30' : 'border-gray-200'}`}>
                <button
                  type="button"
                  onClick={() => {
                    if (!accessoriesExpanded && accessoryItems.length === 0) {
                      setAccessoryItems([{
                        id: `item-${Date.now()}`,
                        category: '',
                        itemType: '',
                        quantity: 0,
                        costPerPiece: 0,
                        pricePerItem: 0,
                        totalPrice: 0,
                        availableStock: 0,
                        isVaporizer: false,
                        usagePrice: 0,
                        sellingPrice: 0,
                        markup: 20
                      }]);
                    }
                    setAccessoriesExpanded(!accessoriesExpanded);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${accessoriesExpanded ? 'bg-purple-100/50' : 'hover:bg-gray-50'}`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${accessoriesExpanded ? 'bg-purple-600' : 'bg-gray-300'}`}>
                      <CubeIcon className="w-4 h-4 text-white" />
                    </div>
                    <div>
                      <span className="font-semibold text-gray-900">Accessories</span>
                      {accessoryItems.some(item => item.quantity > 0) && (
                        <Badge className="ml-2 bg-purple-100 text-purple-700 border-purple-200">
                          {accessoryItems.filter(i => i.quantity > 0).length} items
                        </Badge>
                      )}
                    </div>
                  </div>
                  <svg className={`w-5 h-5 text-gray-500 transition-transform ${accessoriesExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {accessoriesExpanded && (
                  <div className="p-4 border-t border-purple-200">
                    <ProfessionalAccessorySelector
                      accessoryItems={accessoryItems}
                      setAccessoryItems={setAccessoryItems}
                      onValidationChange={setHasAccessoryErrors}
                      onInventoryValidationChange={handleInventoryValidationChange}
                    />
                  </div>
                )}
              </div>

              {/* ========== SECTION 4: PAYMENT ========== */}
              <div className={`border rounded-xl overflow-hidden transition-all ${paymentExpanded ? 'border-blue-200 bg-blue-50/30' : 'border-gray-200'}`}>
                <button
                  type="button"
                  onClick={() => setPaymentExpanded(!paymentExpanded)}
                  className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${paymentExpanded ? 'bg-blue-100/50' : 'hover:bg-gray-50'}`}
                >
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${paymentExpanded ? 'bg-blue-600' : 'bg-gray-300'}`}>
                      <CreditCardIcon className="w-4 h-4 text-white" />
                    </div>
                    <div>
                      <span className="font-semibold text-gray-900">Payment Received</span>
                      {salePaymentAmount > 0 && (
                        <Badge className="ml-2 bg-blue-100 text-blue-700 border-blue-200">
                          {formatCurrency(salePaymentAmount)}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <svg className={`w-5 h-5 text-gray-500 transition-transform ${paymentExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {paymentExpanded && (
                  <div className="p-4 border-t border-blue-200">
                    {(() => {
                      const txnSummary = getUnifiedTransactionSummary();
                      const maxAllowedPayment = getMaxAllowedPayment(txnSummary);
                      const hasSaleCharges = txnSummary.hasDelivery || txnSummary.hasAccessories;
                      const isPaymentOnly = !hasSaleCharges && !txnSummary.hasReturns;
                      const outstandingOwed = getCustomerOutstandingOwed();

                      // Calculate excess payment and customer credit
                      let creditCreated = 0;
                      let excessAppliedToOutstanding = 0;

                      if (hasSaleCharges) {
                        if (salePaymentAmount > txnSummary.netAmount) {
                          const excess = salePaymentAmount - txnSummary.netAmount;
                          if (outstandingOwed > 0) {
                            excessAppliedToOutstanding = Math.min(excess, outstandingOwed);
                            creditCreated = Math.max(0, excess - outstandingOwed);
                          } else {
                            creditCreated = excess;
                          }
                        }
                      } else if (isPaymentOnly || txnSummary.hasReturns) {
                        if (salePaymentAmount > outstandingOwed) {
                          creditCreated = Math.max(0, salePaymentAmount - outstandingOwed);
                        }
                      }

                      return (
                        <>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div>
                              <label className="block text-sm font-medium text-gray-700 mb-1">Amount (PKR)</label>
                              <Input
                                type="number"
                                min="0"
                                step="1"
                                value={salePaymentAmount || ''}
                                onChange={(e) => {
                                  setIsAutoPayment(false); // Disable auto-sync on manual input
                                  setSalePaymentAmount(Math.round(parseFloat(e.target.value) || 0));
                                }}
                                placeholder="0"
                                className={`w-full px-3 py-1 text-sm border rounded-md focus:outline-none focus:ring-2 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield] h-9 ${isAutoPayment
                                  ? 'border-blue-400 bg-blue-50 ring-2 ring-blue-100 focus:ring-blue-500 focus:border-blue-500'
                                  : 'border-gray-300 bg-white focus:ring-blue-500 focus:border-blue-500'
                                  }`}
                                onWheel={(e) => e.currentTarget.blur()}
                              />
                              {hasSaleCharges && salePaymentAmount > txnSummary.netAmount ? (
                                <p className="mt-1.5 text-xs font-medium text-green-600">
                                  {creditCreated > 0 && excessAppliedToOutstanding > 0
                                    ? `${formatCurrency(creditCreated)} will be added as customer credit (${formatCurrency(excessAppliedToOutstanding)} applied to previous outstanding).`
                                    : creditCreated > 0
                                      ? `${formatCurrency(creditCreated)} will be added as customer credit.`
                                      : `${formatCurrency(excessAppliedToOutstanding)} will be applied towards previous outstanding balance.`}
                                </p>
                              ) : hasSaleCharges && salePaymentAmount === txnSummary.netAmount && salePaymentAmount > 0 ? (
                                <p className="mt-1.5 text-xs text-gray-500">
                                  This transaction will be fully paid.
                                </p>
                              ) : hasSaleCharges && salePaymentAmount > 0 && salePaymentAmount < txnSummary.netAmount ? (
                                <p className="mt-1.5 text-xs text-gray-500">
                                  Remaining {formatCurrency(txnSummary.netAmount - salePaymentAmount)} will be added to customer&apos;s outstanding balance.
                                </p>
                              ) : isPaymentOnly && creditCreated > 0 ? (
                                <p className="mt-1.5 text-xs font-medium text-green-600">
                                  {formatCurrency(creditCreated)} will be added as customer credit.
                                </p>
                              ) : (
                                <p className="mt-1.5 text-xs text-gray-500">
                                  {hasSaleCharges
                                    ? `Net amount for this transaction: ${formatCurrency(txnSummary.netAmount)}`
                                    : isPaymentOnly
                                      ? outstandingOwed > 0
                                        ? `Outstanding owed: ${formatCurrency(outstandingOwed)}. Any excess will become customer credit.`
                                        : 'This payment will be added as customer credit.'
                                      : 'Payment will be applied to customer account balance.'}
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="block text-sm font-medium text-gray-700 mb-1">Method</label>
                              <CustomSelect
                                name="salePaymentMethod"
                                value={salePaymentMethod}
                                onChange={(val) => setSalePaymentMethod(val as string)}
                                placeholder="Select method"
                                options={paymentMethodOptions}
                                className="h-9"
                              />
                            </div>
                            <div>
                              <label className="block text-sm font-medium text-gray-700 mb-1">Reference (Optional)</label>
                              <Input
                                value={salePaymentReference}
                                onChange={(e) => setSalePaymentReference(e.target.value)}
                                placeholder="Page #, Check #, Trans ID..."
                                className="w-full px-3 py-1 text-sm border border-gray-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 h-9"
                              />
                            </div>
                          </div>

                          {/* Quick Pay Button */}
                          {maxAllowedPayment > 0 && (
                            <Button
                              type="button"
                              onClick={() => {
                                setIsAutoPayment(!isPaymentOnly);
                                setSalePaymentAmount(maxAllowedPayment);
                              }}
                              variant={isAutoPayment ? "default" : "outline"}
                              size="sm"
                              className={`mt-3 text-blue-700 border-blue-300 hover:bg-blue-50 ${isAutoPayment ? 'bg-blue-100 ring-2 ring-blue-400' : ''}`}
                            >
                              {isAutoPayment
                                ? '✓ Auto-Syncing'
                                : isPaymentOnly
                                  ? `Pay Full Outstanding (${formatCurrency(maxAllowedPayment)})`
                                  : `Pay Full Amount (${formatCurrency(maxAllowedPayment)})`}
                            </Button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* ========== BILL DISCOUNT ========== */}
              {(() => {
                const summary = getUnifiedTransactionSummary();
                if (!summary.hasDelivery && !summary.hasAccessories) return null;
                return (
                  <div className="p-3 bg-white border border-emerald-200 rounded-xl">
                    <label htmlFor="bill-discount" className="block text-sm font-medium text-gray-900">
                      Discount
                    </label>
                    <p className="text-xs text-gray-500 mt-0.5 mb-2">
                      Whole rupees off this bill. Cylinder and accessory prices stay the same.
                    </p>
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-gray-500">Rs</span>
                      <Input
                        id="bill-discount"
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        value={discountInput || ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            setDiscountInput(0);
                            return;
                          }
                          const n = Math.round(Number(raw));
                          setDiscountInput(Number.isFinite(n) && n > 0 ? n : 0);
                        }}
                        placeholder="0"
                        className="h-9 max-w-[160px]"
                      />
                    </div>
                    {discountInput > summary.discountAmount && summary.grossSaleAmount > 0 && (
                      <p className="text-xs text-amber-700 mt-2">
                        Discount is limited to the sale amount of {formatCurrency(summary.grossSaleAmount)}.
                      </p>
                    )}
                  </div>
                );
              })()}

              {/* ========== TRANSACTION SUMMARY ========== */}
              {(() => {
                const summary = getUnifiedTransactionSummary();
                const hasAnyData = summary.hasDelivery || summary.hasAccessories || summary.hasReturns || summary.hasPayment;

                if (!hasAnyData) return null;

                return (
                  <div className="p-3 bg-gradient-to-r from-slate-50 to-slate-100 border border-slate-200 rounded-xl">
                    <h4 className="font-semibold text-gray-900 mb-2 flex items-center gap-2 text-sm">
                      <CalculatorIcon className="w-4 h-4 text-slate-600" />
                      Transaction Summary
                    </h4>

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2">
                      {summary.hasDelivery && (
                        <div className="bg-white p-2 rounded-lg border border-gray-200">
                          <div className="text-[10px] text-gray-500 uppercase tracking-wider">Sale</div>
                          <div className="text-base font-bold text-gray-900">{formatCurrency(summary.deliveryTotal)}</div>
                          <div className="text-[10px] text-gray-500">{summary.totalDelivered} cylinders</div>
                        </div>
                      )}
                      {summary.hasAccessories && (
                        <div className="bg-white p-2 rounded-lg border border-gray-200">
                          <div className="text-[10px] text-gray-500 uppercase tracking-wider">Accessories</div>
                          <div className="text-base font-bold text-gray-900">{formatCurrency(summary.accessoryTotal)}</div>
                        </div>
                      )}
                      {summary.totalBuybackCredit > 0 && (
                        <div className="bg-white p-2 rounded-lg border border-green-200">
                          <div className="text-[10px] text-green-600 uppercase tracking-wider">Buyback Credit</div>
                          <div className="text-base font-bold text-green-600">-{formatCurrency(summary.totalBuybackCredit)}</div>
                          <div className="text-[10px] text-gray-500">{summary.totalBuybackQuantity} cylinders</div>
                        </div>
                      )}
                      {summary.totalEmptyReturned > 0 && (
                        <div className="bg-white p-2 rounded-lg border border-gray-200">
                          <div className="text-[10px] text-gray-500 uppercase tracking-wider">Empty Returns</div>
                          <div className="text-base font-bold text-gray-600">{summary.totalEmptyReturned}</div>
                          <div className="text-[10px] text-gray-500">No credit</div>
                        </div>
                      )}
                    </div>

                    <div className="border-t border-slate-300 pt-2 space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-600">Gross Amount:</span>
                        <span className="font-medium">{formatCurrency(summary.grossSaleAmount)}</span>
                      </div>
                      {summary.totalBuybackCredit > 0 && (
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-600">Less Buyback Credit:</span>
                          <span className="font-medium text-green-600">-{formatCurrency(summary.totalBuybackCredit)}</span>
                        </div>
                      )}
                      {summary.discountAmount > 0 && (
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-600">Less Discount:</span>
                          <span className="font-medium text-emerald-700">-{formatCurrency(summary.discountAmount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-sm font-semibold border-t border-slate-200 pt-1">
                        <span>Net Amount:</span>
                        <span>{formatCurrency(summary.netAmount)}</span>
                      </div>
                      {summary.hasPayment && (
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-600">Payment Received:</span>
                          <span className="font-medium text-blue-600">-{formatCurrency(summary.paymentReceived)}</span>
                        </div>
                      )}
                      <div className={`flex justify-between text-base font-bold border-t border-slate-300 pt-1 ${summary.balanceImpact > 0 ? 'text-red-600' : summary.balanceImpact < 0 ? 'text-green-600' : 'text-gray-900'
                        }`}>
                        <span>Balance Impact:</span>
                        <span>
                          {summary.balanceImpact > 0 ? '+' : ''}{formatCurrency(summary.balanceImpact)}
                          <span className="text-[10px] font-normal ml-1">
                            ({summary.balanceImpact > 0 ? 'owes' : summary.balanceImpact < 0 ? 'overpaid' : 'settled'})
                          </span>
                        </span>
                      </div>

                      {/* Cylinder Summary */}
                      {(summary.totalDelivered > 0 || summary.totalReturned > 0) && (
                        <div className="text-xs text-gray-600 pt-1 border-t border-slate-200">
                          <span className="font-medium">Cylinder Dues: </span>
                          {summary.totalDelivered > 0 && <span className="text-red-600">+{summary.totalDelivered} delivered</span>}
                          {summary.totalDelivered > 0 && summary.totalReturned > 0 && <span>, </span>}
                          {summary.totalReturned > 0 && <span className="text-green-600">-{summary.totalReturned} returned</span>}
                          <span className="font-semibold ml-2">
                            (Net: {summary.totalDelivered - summary.totalReturned >= 0 ? '+' : ''}{summary.totalDelivered - summary.totalReturned})
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Form Actions */}
              <div className="flex justify-end gap-3 pt-4 border-t border-gray-200">
                <Button
                  type="button"
                  variant="outline"
                  disabled={submittingTransaction}
                  onClick={() => setShowTransactionForm(false)}
                  className="px-6 h-9 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submittingTransaction}
                  className="px-6 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 h-9 text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                >
                  {submittingTransaction ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-1" />
                      <span>Creating Transaction...</span>
                    </>
                  ) : (
                    'Create Transaction'
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Transaction Ledger */}
      <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg font-semibold text-gray-900">Transaction Ledger</CardTitle>
              <CardDescription className="text-gray-600 font-medium">
                Complete transaction history with running balance
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              {/* Date Filter Button */}
              <div className="relative date-filter-container">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!showDateFilter) {
                      setDraftDateFilter(dateFilter);
                    }
                    setShowDateFilter(!showDateFilter);
                  }}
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

                {/* Date Filter Dropdown */}
                {showDateFilter && (
                  <div className="absolute right-0 top-full mt-2 w-80 bg-white border border-gray-200 rounded-lg shadow-lg z-50 p-4 date-filter-container">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                        <CalendarIcon className="w-4 h-4" />
                        Filter by Date Range
                      </h3>
                      <button
                        onClick={() => setShowDateFilter(false)}
                        className="text-gray-400 hover:text-gray-600"
                      >
                        <XMarkIcon className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1.5">
                          Start Date
                        </label>
                        <Input
                          type="date"
                          value={draftDateFilter.startDate}
                          onChange={(e) => {
                            setDraftDateFilter((prev) => ({ ...prev, startDate: e.target.value }));
                          }}
                          className="w-full text-sm"
                          max={draftDateFilter.endDate || todayLocalDate()}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1.5">
                          End Date
                        </label>
                        <Input
                          type="date"
                          value={draftDateFilter.endDate}
                          onChange={(e) => {
                            setDraftDateFilter((prev) => ({ ...prev, endDate: e.target.value }));
                          }}
                          className="w-full text-sm"
                          min={draftDateFilter.startDate || undefined}
                          max={todayLocalDate()}
                        />
                      </div>

                      <div className="flex gap-2 pt-2 border-t border-gray-200">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            const cleared = { startDate: '', endDate: '' };
                            setDraftDateFilter(cleared);
                            setDateFilter(cleared);
                            setPagination((prev) => ({ ...prev, page: 1 }));
                            setShowDateFilter(false);
                          }}
                          className="flex-1 text-xs"
                        >
                          Clear
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => {
                            setDateFilter(draftDateFilter);
                            setPagination((prev) => ({ ...prev, page: 1 }));
                            setShowDateFilter(false);
                          }}
                          className="flex-1 text-xs"
                        >
                          Apply Filter
                        </Button>
                      </div>

                      {(draftDateFilter.startDate || draftDateFilter.endDate) && (
                        <div className="pt-2 border-t border-gray-200">
                          <p className="text-xs text-gray-600">
                            {(draftDateFilter.startDate && draftDateFilter.endDate) ? (
                              <>
                                Showing transactions from <strong>{formatFilterDateShort(draftDateFilter.startDate)}</strong> to <strong>{formatFilterDateShort(draftDateFilter.endDate)}</strong>
                              </>
                            ) : draftDateFilter.startDate ? (
                              <>
                                Showing transactions from <strong>{formatFilterDateShort(draftDateFilter.startDate)}</strong> onwards
                              </>
                            ) : (
                              <>
                                Showing transactions up to <strong>{formatFilterDateShort(draftDateFilter.endDate)}</strong>
                              </>
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Trans Report Button */}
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
                  {downloadingReport && (
                    <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-gray-600 ml-1"></div>
                  )}
                </Button>

                {/* Report Date Filter Dropdown */}
                {showReportDateFilter && (
                  <div className={`absolute right-0 w-80 bg-white border border-gray-200 rounded-lg shadow-lg z-50 p-4 report-date-filter-container ${transactions.length < 5 ? 'bottom-full mb-2' : 'top-full mt-2'}`}>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                        <CalendarIcon className="w-4 h-4" />
                        Select Date Range for Report
                      </h3>
                      <button
                        onClick={() => setShowReportDateFilter(false)}
                        className="text-gray-400 hover:text-gray-600"
                      >
                        <XMarkIcon className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1.5">
                          Start Date
                        </label>
                        <Input
                          type="date"
                          value={reportDateFilter.startDate}
                          onChange={(e) => setReportDateFilter({ ...reportDateFilter, startDate: e.target.value })}
                          className="w-full text-sm"
                          max={reportDateFilter.endDate || todayLocalDate()}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1.5">
                          End Date
                        </label>
                        <Input
                          type="date"
                          value={reportDateFilter.endDate}
                          onChange={(e) => setReportDateFilter({ ...reportDateFilter, endDate: e.target.value })}
                          className="w-full text-sm"
                          min={reportDateFilter.startDate || undefined}
                          max={todayLocalDate()}
                        />
                      </div>

                      <div className="flex gap-2 pt-2 border-t border-gray-200">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setReportDateFilter({ startDate: '', endDate: '' });
                          }}
                          className="flex-1 text-xs"
                        >
                          Clear
                        </Button>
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
                        <Button
                          size="sm"
                          onClick={handleDownloadReport}
                          disabled={downloadingReport || sharingReport}
                          className="flex-1 text-xs"
                        >
                          {downloadingReport ? (
                            <div className="flex items-center justify-center">
                              <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-white mr-2"></div>
                              Generating...
                            </div>
                          ) : (
                            'Download Report'
                          )}
                        </Button>
                      </div>

                      {(reportDateFilter.startDate || reportDateFilter.endDate) && (
                        <div className="pt-2 border-t border-gray-200">
                          <p className="text-xs text-gray-600">
                            {(reportDateFilter.startDate && reportDateFilter.endDate) ? (
                              <>
                                Report will include transactions from <strong>{new Date(reportDateFilter.startDate).toLocaleDateString()}</strong> to <strong>{new Date(reportDateFilter.endDate).toLocaleDateString()}</strong>
                              </>
                            ) : reportDateFilter.startDate ? (
                              <>
                                Report will include transactions from <strong>{new Date(reportDateFilter.startDate).toLocaleDateString()}</strong> onwards
                              </>
                            ) : (
                              <>
                                Report will include transactions up to <strong>{new Date(reportDateFilter.endDate).toLocaleDateString()}</strong>
                              </>
                            )}
                          </p>
                        </div>
                      )}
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
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Date / Time
                  </th>
                  <th className="px-6 py-3 text-center text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Bill S.No / Ref
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Transaction Type
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Details
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Debit
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Credit
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Balance After
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className={`bg-white divide-y divide-gray-200 transition-opacity duration-150 ${isRefreshing ? 'opacity-65' : 'opacity-100'}`}>
                {transactions.map((transaction) => (
                  <tr key={transaction.id} className={transaction.voided ? 'opacity-50' : ''}>
                    <td className="px-6 py-4 whitespace-nowrap" suppressHydrationWarning>
                      <div className="text-sm font-medium text-gray-900">{formatDate(transaction.date)}</div>
                      <div className="text-xs text-gray-500 mt-0.5">{formatTime(transaction.time)}</div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-center">
                      <div className="text-sm font-mono text-gray-500">{transaction.billSno}</div>
                      {(() => {
                        const rawRef = (transaction.paymentReference || '').trim();
                        const displayRef =
                          rawRef &&
                            rawRef !== OPENING_DUES_REF &&
                            rawRef !== BALANCE_DISCOUNT_REF &&
                            rawRef !== 'Payment'
                            ? rawRef
                            : '';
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
                      {(() => {
                        // Categorize items to show appropriate badges
                        const saleItems = transaction.items.filter((item: any) =>
                          (item.pricePerItem > 0 || (item.category && item.category.toLowerCase().includes('vaporizer'))) && !item.returnedCondition
                        );
                        const buybackItems = transaction.items.filter((item: any) =>
                          item.returnedCondition === 'EMPTY' && item.remainingKg && Number(item.remainingKg) > 0
                        );
                        const emptyReturnItems = transaction.items.filter((item: any) =>
                          item.returnedCondition === 'EMPTY' && (!item.remainingKg || Number(item.remainingKg) === 0)
                        );

                        const hasSales = saleItems.length > 0;
                        const hasBuyback = buybackItems.length > 0;
                        const hasEmptyReturns = emptyReturnItems.length > 0;

                        return (
                          <div className="flex flex-wrap gap-1">
                            {/* Primary transaction type badge */}
                            {transaction.transactionType === 'SALE' && hasSales && (
                              <Badge variant="success">SALE</Badge>
                            )}
                            {transaction.transactionType === 'PAYMENT' && (
                              <Badge variant="info">PAYMENT</Badge>
                            )}
                            {isBalanceDiscountTransaction(transaction) && (
                              <Badge variant="success">DISCOUNT</Badge>
                            )}
                            {/* Show BUYBACK badge if there are buyback items */}
                            {(transaction.transactionType === 'BUYBACK' || hasBuyback) && hasBuyback && (
                              <Badge variant="warning">BUYBACK</Badge>
                            )}
                            {/* Show RETURN badge if there are empty return items — gray so it is not confused with PAYMENT blue */}
                            {(transaction.transactionType === 'RETURN_EMPTY' || hasEmptyReturns) && hasEmptyReturns && (
                              <Badge variant="default">RETURN</Badge>
                            )}
                            {/* Fallback for other transaction types */}
                            {!hasSales && !hasBuyback && !hasEmptyReturns && transaction.transactionType !== 'PAYMENT' && !isBalanceDiscountTransaction(transaction) && (
                              <Badge variant="secondary">{transaction.transactionType}</Badge>
                            )}
                            {transaction.voided && <Badge variant="destructive">VOIDED</Badge>}

                            {/* Payment status for SALE transactions */}
                            {transaction.transactionType === 'SALE' && transaction.paymentStatus && (
                              <Badge
                                variant={
                                  transaction.paymentStatus === 'FULLY_PAID' ? 'success' :
                                    transaction.paymentStatus === 'PARTIAL' ? 'warning' :
                                      'destructive'
                                }
                                className="text-xs"
                              >
                                {transaction.paymentStatus === 'FULLY_PAID' ? 'Paid' :
                                  transaction.paymentStatus === 'PARTIAL' ? 'Partial' :
                                    'Unpaid'}
                                {transaction.paidAmount && transaction.paymentStatus !== 'UNPAID' && (
                                  <span className="ml-1">
                                    ({formatCurrency(Number(transaction.paidAmount))})
                                  </span>
                                )}
                              </Badge>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-700">
                      {(() => {
                        // Categorize items for grouped display
                        const saleItems = transaction.items.filter((item: any) =>
                          (item.pricePerItem > 0 || (item.category && item.category.toLowerCase().includes('vaporizer'))) && !item.returnedCondition
                        );
                        const buybackItems = transaction.items.filter((item: any) =>
                          item.returnedCondition === 'EMPTY' && item.remainingKg && Number(item.remainingKg) > 0
                        );
                        const emptyReturnItems = transaction.items.filter((item: any) =>
                          item.returnedCondition === 'EMPTY' && (!item.remainingKg || Number(item.remainingKg) === 0)
                        );

                        return (
                          <div className="max-w-md space-y-1">
                            {/* SALE ITEMS */}
                            {saleItems.length > 0 && (
                              <div>
                                <span className="text-xs font-semibold text-green-700 bg-green-50 px-1 rounded">Sold:</span>
                                {saleItems.map((item: any, index: number) => (
                                  <span key={`sale-${index}`} className="text-xs text-gray-700 ml-1">
                                    {(() => {
                                      let displayName = getTransactionItemDisplayName(item);
                                      // Vaporizer specific logic
                                      const isVaporizer = item.category && item.category.toLowerCase().includes('vaporizer');
                                      if (isVaporizer) {
                                        const costPrice = item.costPrice ? Number(item.costPrice) : 0;
                                        const sellingPrice = item.sellingPrice ? Number(item.sellingPrice) : 0;
                                        const pricePerItem = Number(item.pricePerItem || 0);

                                        if (pricePerItem > 0) {
                                          if (costPrice > 0 && sellingPrice === 0) {
                                            displayName += ` (Charged: ${formatCurrency(costPrice)})`;
                                          } else if (costPrice === 0 && sellingPrice > 0) {
                                            displayName += ` (Sold: ${formatCurrency(sellingPrice)})`;
                                          } else if (costPrice > 0 && sellingPrice > 0) {
                                            displayName += ` (Charged: ${formatCurrency(costPrice)}, Sold: ${formatCurrency(sellingPrice)})`;
                                          }
                                        } else {
                                          displayName += ' (Not Charged)';
                                        }
                                      }
                                      return displayName;
                                    })()} x{item.quantity}
                                    {index < saleItems.length - 1 ? ', ' : ''}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* BUYBACK ITEMS */}
                            {buybackItems.length > 0 && (
                              <div>
                                <span className="text-xs font-semibold text-orange-700 bg-orange-50 px-1 rounded">Buyback:</span>
                                {buybackItems.map((item: any, index: number) => (
                                  <span key={`buyback-${index}`} className="text-xs text-gray-700 ml-1">
                                    {getTransactionItemDisplayName(item)} x{item.quantity}
                                    <span className="text-gray-500">
                                      ({item.remainingKg}kg, {((item.buybackRate || 0) * 100).toFixed(0)}%)
                                    </span>
                                    {index < buybackItems.length - 1 ? ', ' : ''}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* EMPTY RETURN ITEMS */}
                            {emptyReturnItems.length > 0 && (
                              <div>
                                <span className="text-xs font-semibold text-gray-600 bg-gray-100 px-1 rounded">Returned:</span>
                                {emptyReturnItems.map((item: any, index: number) => (
                                  <span key={`return-${index}`} className="text-xs text-gray-600 ml-1">
                                    {getTransactionItemDisplayName(item)} x{item.quantity}
                                    {index < emptyReturnItems.length - 1 ? ', ' : ''}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* PAYMENT-ONLY transactions */}
                            {transaction.transactionType === 'PAYMENT' && transaction.items.length === 0 && (
                              <span className="text-xs text-gray-500 italic">Payment received</span>
                            )}

                            {isBalanceDiscountTransaction(transaction) && (
                              <span className="text-xs text-emerald-700 italic font-medium">Balance discount</span>
                            )}

                            {/* Opening balance entry */}
                            {transaction.notes === 'Opening Balance' && (
                              <span className="text-xs text-indigo-600 italic font-medium">Opening balance</span>
                            )}

                            {/* Opening cylinder dues entry */}
                            {transaction.notes === 'Opening Cylinder Dues' && (
                              <div>
                                <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 px-1 rounded">Opening dues:</span>
                                {transaction.items.map((item: any, index: number) => (
                                  <span key={`opening-${index}`} className="text-xs text-gray-700 ml-1">
                                    {getTransactionItemDisplayName(item)} x{item.quantity}
                                    {index < transaction.items.length - 1 ? ', ' : ''}
                                  </span>
                                ))}
                              </div>
                            )}

                            {billDiscountAmount(transaction.discountAmount) > 0 && (
                              <div className="text-xs font-medium text-emerald-700">
                                Discount {formatCurrency(billDiscountAmount(transaction.discountAmount))}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-red-600 font-medium">
                      {(() => {
                        if (transaction.transactionType === 'SALE') {
                          // Categorize items using the same logic as the report
                          const saleItems = transaction.items?.filter((item: B2BTransactionItem) => {
                            const hasRegularPrice = item.pricePerItem && Number(item.pricePerItem) > 0;
                            const isVaporizer = item.category && item.category.toLowerCase().includes('vaporizer');
                            const hasBuybackRateSet = item.buybackRate !== null && item.buybackRate !== undefined;
                            return (hasRegularPrice || isVaporizer) && !hasBuybackRateSet;
                          }) || [];

                          const buybackItems = transaction.items?.filter((item: B2BTransactionItem) => {
                            const hasBuybackRateSet = item.buybackRate !== null && item.buybackRate !== undefined;
                            return hasBuybackRateSet;
                          }) || [];

                          // Calculate sale total
                          const saleTotal = saleItems.reduce((sum: number, item: B2BTransactionItem) => {
                            return sum + (Number(item.totalPrice) || 0);
                          }, 0);

                          // Calculate buyback credit
                          const buybackCredit = buybackItems.reduce((sum: number, item: B2BTransactionItem) => {
                            return sum + (Number(item.totalPrice) || 0);
                          }, 0);

                          const debitAmount = displayedSaleDebit({
                            saleTotal,
                            buybackCredit,
                            discount: transaction.discountAmount,
                            fallbackTotal: Number(transaction.totalAmount) || 0,
                          });
                          if (debitAmount > 0 || saleTotal > 0) {
                            return formatCurrency(debitAmount);
                          }
                          return '-';
                        }
                        return '-';
                      })()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-green-600 font-medium">
                      {(() => {
                        // Show credit for payment transactions
                        if (['PAYMENT', 'ADJUSTMENT', 'CREDIT_NOTE'].includes(transaction.transactionType)) {
                          return formatCurrency(transaction.totalAmount);
                        }

                        // For pure BUYBACK transactions
                        if (transaction.transactionType === 'BUYBACK') {
                          return formatCurrency(transaction.totalAmount);
                        }

                        // For SALE transactions, show only paid amount (buyback credit is already deducted from debit)
                        if (transaction.transactionType === 'SALE') {
                          const paidAmount = transaction.paidAmount ? Number(transaction.paidAmount) : 0;
                          return paidAmount > 0 ? formatCurrency(paidAmount) : '-';
                        }

                        return '-';
                      })()}
                    </td>
                    <td className={`px-6 py-4 whitespace-nowrap text-sm font-semibold ${(() => {
                      // runningBalance from API is positive when customer owes (Sales - Payments)
                      // We negate it for display, so negative = customer owes (red)
                      const rawBalance = -(transaction.runningBalance || 0);
                      const netBalance = Math.round(rawBalance) === 0 ? 0 : rawBalance;
                      if (netBalance < 0) return 'text-red-600'; // Customer owes you
                      if (netBalance > 0) return 'text-green-600'; // Customer has credit
                      return 'text-gray-900'; // Balance settled (black)
                    })()
                      }`}>
                      {(() => {
                        const rawBalance = -(transaction.runningBalance || 0);
                        const netBalance = Math.round(rawBalance) === 0 ? 0 : rawBalance;
                        return formatCurrency(netBalance);
                      })()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async () => {
                          setSelectedTransaction(transaction);
                          setShowTransactionDetail(true);
                          // Fetch full transaction details with items
                          try {
                            setLoadingTransaction(true);
                            const response = await fetch(`/api/customers/b2b/transactions/${transaction.id}`);
                            if (response.ok) {
                              const data = await response.json();
                              setSelectedTransaction(data);
                            }
                          } catch (err) {
                            console.error('Error fetching transaction details:', err);
                          } finally {
                            setLoadingTransaction(false);
                          }
                        }}
                      >
                        <EyeIcon className="w-4 h-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {pagination.pages > 1 && (
            <div className="flex items-center justify-between mt-6">
              <p className="text-sm text-gray-700">
                Showing {((pagination.page - 1) * pagination.limit) + 1} to{' '}
                {Math.min(pagination.page * pagination.limit, pagination.total)} of{' '}
                {pagination.total} transactions
              </p>
              <div className="flex space-x-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pagination.page === 1}
                  onClick={() => setPagination(prev => ({ ...prev, page: prev.page - 1 }))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pagination.page === pagination.pages}
                  onClick={() => setPagination(prev => ({ ...prev, page: prev.page + 1 }))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Margin Category Edit Modal */}
      {showCategoryEdit && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-sm shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-5 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-base font-bold text-gray-900">Change Margin Category</h3>
                <p className="text-[11px] text-gray-500 mt-0.5">Select a new margin category for {customer?.name}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowCategoryEdit(false)} className="h-8 w-8 p-0 rounded-full">
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>

            <div className="p-5">
              <div className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5">
                    Current Category
                  </label>
                  <div className="p-2.5 bg-gray-50 rounded-lg border border-gray-200">
                    <p className="text-sm font-medium text-gray-900">
                      {customer?.marginCategory ?
                        `${customer.marginCategory.name}` :
                        'Not assigned'
                      }
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5">
                    New Category *
                  </label>
                  <CustomSelect
                    name="marginCategoryId"
                    disabled={loadingCategories || updatingCategory}
                    value={selectedCategoryId}
                    onChange={(val) => {
                      setSelectedCategoryId(val as string);
                    }}
                    className="h-9 text-sm"
                    placeholder="Select new margin category"
                    options={marginCategories.map((category) => ({
                      value: category.id,
                      label: category.name
                    }))}
                  />
                  <p className="text-[11px] text-gray-500 mt-1.5">
                    This will immediately affect pricing for new transactions
                  </p>
                </div>
              </div>

              <div className="flex justify-end space-x-3 mt-6 pt-4 border-t border-gray-50">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setShowCategoryEdit(false);
                    setSelectedCategoryId('');
                  }}
                  disabled={updatingCategory}
                  className="font-medium h-9"
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  onClick={updateCustomerCategory}
                  disabled={updatingCategory || !selectedCategoryId}
                  className="font-medium bg-blue-600 hover:bg-blue-700 text-white h-9"
                >
                  {updatingCategory ? 'Updating...' : 'Update Category'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transaction Detail Modal */}
      {showTransactionDetail && selectedTransaction && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl bg-white shadow-2xl border border-gray-200 overflow-hidden">
            {/* Compact Fixed Header — on mobile the actions stack above the title */}
            <div className="px-4 py-2.5 border-b border-gray-200 bg-slate-50/70 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between shrink-0">
              <h3 className="text-sm sm:text-base font-semibold text-gray-900">
                Transaction Details - {selectedTransaction.billSno}
              </h3>
              <div className="flex items-center gap-1.5 flex-wrap">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    try {
                      const response = await fetch(`/api/customers/b2b/transactions/${selectedTransaction.id}/report`);
                      if (response.ok) {
                        const blob = await response.blob();
                        await downloadPdfBlob(blob, `Transaction-${selectedTransaction.billSno}.pdf`);
                      } else {
                        alert('Failed to download transaction report');
                      }
                    } catch (err) {
                      console.error('Error downloading report:', err);
                      alert('Failed to download transaction report');
                    }
                  }}
                  className="h-8 px-2.5 text-xs flex items-center gap-1.5"
                >
                  <DocumentArrowDownIcon className="w-3.5 h-3.5" />
                  Download Transaction
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleShareTransaction}
                  disabled={sharingTransaction}
                  className="h-8 px-2.5 text-xs flex items-center gap-1.5"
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
                      onClick={() => {
                        setUndoReason('');
                        setUndoError(null);
                        setShowUndoModal(true);
                      }}
                      disabled={undoingTransaction}
                      title={countdown || undefined}
                      className="h-8 px-2.5 text-xs flex items-center gap-1.5 hover:bg-red-50 hover:border-red-300 hover:text-red-600"
                    >
                      <ArrowPathIcon className="w-3.5 h-3.5" />
                      {undoingTransaction ? 'Undoing...' : 'Undo Transaction'}
                    </Button>
                  );
                })()}
                {selectedTransaction.voided && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-red-400 border border-red-100 rounded-lg bg-red-50">
                    Already Voided
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0"
                  onClick={() => {
                    setShowTransactionDetail(false);
                    setSelectedTransaction(null);
                  }}
                >
                  <XMarkIcon className="w-4 h-4" />
                </Button>
              </div>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto">
              {loadingTransaction ? (
                <div className="text-center py-6">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600 mx-auto"></div>
                  <p className="mt-2 text-xs text-gray-600">Loading transaction details...</p>
                </div>
              ) : (
                <>
                  {/* Compact Transaction Info */}
                  <div className="rounded-lg border border-gray-200 bg-slate-50/60 p-3 space-y-2.5">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
                      <div className="col-span-2">
                        <p className="text-[11px] font-medium text-gray-500">Transaction Type</p>
                        {(() => {
                          // Categorize items to show appropriate badges
                          const saleItems = selectedTransaction.items?.filter((item: any) =>
                            (item.pricePerItem > 0 || (item.category && item.category.toLowerCase().includes('vaporizer'))) && !item.returnedCondition
                          ) || [];
                          const buybackItems = selectedTransaction.items?.filter((item: any) =>
                            item.returnedCondition === 'EMPTY' && item.remainingKg && Number(item.remainingKg) > 0
                          ) || [];
                          const emptyReturnItems = selectedTransaction.items?.filter((item: any) =>
                            item.returnedCondition === 'EMPTY' && (!item.remainingKg || Number(item.remainingKg) === 0)
                          ) || [];

                          const hasSales = saleItems.length > 0;
                          const hasBuyback = buybackItems.length > 0;
                          const hasEmptyReturns = emptyReturnItems.length > 0;

                          return (
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {selectedTransaction.transactionType === 'SALE' && hasSales && (
                                <Badge variant="success" className="text-[10px] px-1.5 py-0.5">SALE</Badge>
                              )}
                              {selectedTransaction.transactionType === 'PAYMENT' && (
                                <Badge variant="info" className="text-[10px] px-1.5 py-0.5">PAYMENT</Badge>
                              )}
                              {isBalanceDiscountTransaction(selectedTransaction) && (
                                <Badge variant="success" className="text-[10px] px-1.5 py-0.5">DISCOUNT</Badge>
                              )}
                              {(selectedTransaction.transactionType === 'BUYBACK' || hasBuyback) && hasBuyback && (
                                <Badge variant="warning" className="text-[10px] px-1.5 py-0.5">BUYBACK</Badge>
                              )}
                              {(selectedTransaction.transactionType === 'RETURN_EMPTY' || hasEmptyReturns) && hasEmptyReturns && (
                                <Badge variant="default" className="text-[10px] px-1.5 py-0.5">RETURN</Badge>
                              )}
                              {!hasSales && !hasBuyback && !hasEmptyReturns && selectedTransaction.transactionType !== 'PAYMENT' && !isBalanceDiscountTransaction(selectedTransaction) && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0.5">{selectedTransaction.transactionType}</Badge>
                              )}
                              {selectedTransaction.voided && <Badge variant="destructive" className="text-[10px] px-1.5 py-0.5">VOIDED</Badge>}

                              {selectedTransaction.transactionType === 'SALE' && selectedTransaction.paymentStatus && (
                                <Badge
                                  variant={
                                    (selectedTransaction.paymentStatus === 'FULLY_PAID' ? 'success' :
                                      selectedTransaction.paymentStatus === 'PARTIAL' ? 'warning' :
                                        'destructive') as 'success' | 'warning' | 'destructive'
                                  }
                                  className="text-[10px] px-1.5 py-0.5"
                                >
                                  {selectedTransaction.paymentStatus === 'FULLY_PAID' ? 'Paid' :
                                    selectedTransaction.paymentStatus === 'PARTIAL' ? 'Partial' :
                                      'Unpaid'}
                                </Badge>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-gray-500">Date</p>
                        <p className="text-xs font-semibold text-gray-900" suppressHydrationWarning>
                          {formatDate(selectedTransaction.date)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-gray-500">Time</p>
                        <p className="text-xs font-semibold text-gray-900" suppressHydrationWarning>
                          {formatTime(selectedTransaction.time)}
                        </p>
                      </div>
                      {billDiscountAmount(selectedTransaction.discountAmount) > 0 && (
                        <div>
                          <p className="text-[11px] font-medium text-gray-500">Discount</p>
                          <p className="text-xs font-semibold text-emerald-700">-{formatCurrency(billDiscountAmount(selectedTransaction.discountAmount))}</p>
                        </div>
                      )}
                      <div>
                        <p className="text-[11px] font-medium text-gray-500">Total Amount</p>
                        <p className="text-xs font-semibold text-gray-900">{formatCurrency(selectedTransaction.totalAmount)}</p>
                      </div>
                      {selectedTransaction.transactionType === 'SALE' && (
                        <>
                          <div>
                            <p className="text-[11px] font-medium text-gray-500">Paid Amount</p>
                            <p className="text-xs font-semibold text-green-600">{formatCurrency(Number(selectedTransaction.paidAmount || 0))}</p>
                          </div>
                          {(() => {
                            const paid = Number(selectedTransaction.paidAmount || 0);
                            const unpaid = selectedTransaction.unpaidAmount !== null && selectedTransaction.unpaidAmount !== undefined
                              ? Number(selectedTransaction.unpaidAmount)
                              : Math.max(0, selectedTransaction.totalAmount - paid);
                            const credit = paid > selectedTransaction.totalAmount
                              ? paid - selectedTransaction.totalAmount
                              : 0;

                            return (
                              <>
                                {unpaid > 0 && (
                                  <div>
                                    <p className="text-[11px] font-medium text-gray-500">Unpaid Amount</p>
                                    <p className="text-xs font-semibold text-red-600">{formatCurrency(unpaid)}</p>
                                  </div>
                                )}
                                {credit > 0 && (
                                  <div>
                                    <p className="text-[11px] font-medium text-gray-500">Credit Added</p>
                                    <p className="text-xs font-semibold text-green-600">+{formatCurrency(credit)}</p>
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          {selectedTransaction.paymentMethod && (
                            <div>
                              <p className="text-[11px] font-medium text-gray-500">Payment Method</p>
                              <p className="text-xs font-semibold text-gray-900">{formatPaymentMethodLabel(selectedTransaction.paymentMethod)}</p>
                            </div>
                          )}
                        </>
                      )}
                      {(() => {
                        const ref = (selectedTransaction.paymentReference || '').trim();
                        if (!ref || ref === OPENING_DUES_REF || ref === BALANCE_DISCOUNT_REF) return null;
                        return (
                          <div>
                            <p className="text-[11px] font-medium text-gray-500">Reference</p>
                            <p className="text-xs font-semibold text-gray-900">{ref}</p>
                          </div>
                        );
                      })()}
                    </div>
                    {(selectedTransaction.notes || (selectedTransaction.voided && selectedTransaction.voidReason)) && (
                      <div className="pt-2 border-t border-gray-200/80 space-y-1.5">
                        {selectedTransaction.notes && (
                          <div>
                            <p className="text-[11px] font-medium text-gray-500">Notes</p>
                            <p className="text-xs font-semibold text-gray-900">{selectedTransaction.notes}</p>
                          </div>
                        )}
                        {selectedTransaction.voided && selectedTransaction.voidReason && (
                          <div className="rounded-md bg-red-50/80 border border-red-200/70 px-2.5 py-1.5">
                            <p className="text-[11px] font-medium text-red-600">Void Reason</p>
                            <p className="text-xs font-semibold text-red-700">{selectedTransaction.voidReason}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Items Table - Grouped by Category */}
                  <div className="rounded-lg border border-gray-200 bg-white overflow-hidden">
                    <div className="px-3 py-2 border-b border-gray-100 bg-slate-50/50">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-700">Transaction Items</h4>
                    </div>
                    <div className="p-3">
                      {selectedTransaction.items && selectedTransaction.items.length > 0 ? (
                        (() => {
                          // Categorize items
                          const saleItems = selectedTransaction.items.filter((item: any) =>
                            (item.pricePerItem > 0 || (item.category && item.category.toLowerCase().includes('vaporizer'))) && !item.returnedCondition
                          );
                          const buybackItems = selectedTransaction.items.filter((item: any) =>
                            item.returnedCondition === 'EMPTY' && item.remainingKg && Number(item.remainingKg) > 0
                          );
                          const emptyReturnItems = selectedTransaction.items.filter((item: any) =>
                            item.returnedCondition === 'EMPTY' && (!item.remainingKg || Number(item.remainingKg) === 0)
                          );

                          const saleTotal = saleItems.reduce((sum: number, item: any) => sum + Number(item.totalPrice || 0), 0);
                          const buybackTotal = buybackItems.reduce((sum: number, item: any) => sum + Number(item.totalPrice || 0), 0);
                          const discountTotal = billDiscountAmount(selectedTransaction.discountAmount);

                          return (
                            <div className="space-y-3">
                              {/* SALE ITEMS */}
                              {saleItems.length > 0 && (
                                <div>
                                  <div className="flex items-center gap-1.5 mb-1.5">
                                    <Badge variant="success" className="text-[10px] px-1.5 py-0.5">SOLD</Badge>
                                    <span className="text-xs font-medium text-gray-700">{saleItems.length} item(s)</span>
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
                                        {saleItems.map((item: any, index: number) => (
                                          <tr key={`sale-${index}`} className="border-t border-green-100">
                                            <td className="px-2.5 py-1.5 text-xs text-gray-900">
                                              {(() => {
                                                let displayName = getTransactionItemDisplayName(item);
                                                // Vaporizer specific logic
                                                const isVaporizer = item.category && item.category.toLowerCase().includes('vaporizer');
                                                if (isVaporizer) {
                                                  const costPrice = item.costPrice ? Number(item.costPrice) : 0;
                                                  const sellingPrice = item.sellingPrice ? Number(item.sellingPrice) : 0;
                                                  const pricePerItem = Number(item.pricePerItem || 0);

                                                  if (pricePerItem > 0) {
                                                    if (costPrice > 0 && sellingPrice === 0) {
                                                      displayName += ` (Charged: ${formatCurrency(costPrice)})`;
                                                    } else if (costPrice === 0 && sellingPrice > 0) {
                                                      displayName += ` (Sold: ${formatCurrency(sellingPrice)})`;
                                                    } else if (costPrice > 0 && sellingPrice > 0) {
                                                      displayName += ` (Charged: ${formatCurrency(costPrice)}, Sold: ${formatCurrency(sellingPrice)})`;
                                                    }
                                                  } else {
                                                    displayName += ' (Not Charged)';
                                                  }
                                                }
                                                return displayName;
                                              })()}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{formatCurrency(Number(item.pricePerItem))}</td>
                                            <td className="px-2.5 py-1.5 text-xs font-semibold text-gray-900">{formatCurrency(Number(item.totalPrice))}</td>
                                          </tr>
                                        ))}
                                        <tr className="bg-green-50 font-semibold">
                                          <td colSpan={3} className="px-2.5 py-1.5 text-right text-xs text-green-800">Subtotal:</td>
                                          <td className="px-2.5 py-1.5 text-xs text-green-800">{formatCurrency(saleTotal)}</td>
                                        </tr>
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}

                              {/* BUYBACK ITEMS */}
                              {buybackItems.length > 0 && (
                                <div>
                                  <div className="flex items-center gap-1.5 mb-1.5">
                                    <Badge variant="warning" className="text-[10px] px-1.5 py-0.5">BUYBACK</Badge>
                                    <span className="text-xs font-medium text-gray-700">{buybackItems.length} cylinder(s)</span>
                                    <span className="text-xs text-orange-600">(Credit to customer)</span>
                                  </div>
                                  <div className="overflow-x-auto border border-orange-200 rounded-md">
                                    <table className="w-full border-collapse">
                                      <thead>
                                        <tr className="bg-orange-50">
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Cylinder</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Qty</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Remaining Gas</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Rate</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-orange-700 uppercase">Credit</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {buybackItems.map((item: any, index: number) => (
                                          <tr key={`buyback-${index}`} className="border-t border-orange-100">
                                            <td className="px-2.5 py-1.5 text-xs text-gray-900">{getTransactionItemDisplayName(item)}</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.remainingKg)} kg</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{((item.buybackRate || 0) * 100).toFixed(0)}%</td>
                                            <td className="px-2.5 py-1.5 text-xs font-semibold text-orange-600">{formatCurrency(Number(item.totalPrice))}</td>
                                          </tr>
                                        ))}
                                        <tr className="bg-orange-50 font-semibold">
                                          <td colSpan={4} className="px-2.5 py-1.5 text-right text-xs text-orange-800">Total Credit:</td>
                                          <td className="px-2.5 py-1.5 text-xs text-orange-800">{formatCurrency(buybackTotal)}</td>
                                        </tr>
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}

                              {/* EMPTY RETURN ITEMS */}
                              {emptyReturnItems.length > 0 && (
                                <div>
                                  <div className="flex items-center gap-1.5 mb-1.5">
                                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0.5">RETURNED EMPTY</Badge>
                                    <span className="text-xs font-medium text-gray-700">{emptyReturnItems.length} cylinder(s)</span>
                                    <span className="text-xs text-gray-500">(No credit)</span>
                                  </div>
                                  <div className="overflow-x-auto border border-gray-200 rounded-md">
                                    <table className="w-full border-collapse">
                                      <thead>
                                        <tr className="bg-gray-50">
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-gray-600 uppercase">Cylinder</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-gray-600 uppercase">Qty</th>
                                          <th className="px-2.5 py-1.5 text-left text-[11px] font-semibold text-gray-600 uppercase">Status</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {emptyReturnItems.map((item: any, index: number) => (
                                          <tr key={`return-${index}`} className="border-t border-gray-100">
                                            <td className="px-2.5 py-1.5 text-xs text-gray-900">{getTransactionItemDisplayName(item)}</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-700">{Number(item.quantity)}</td>
                                            <td className="px-2.5 py-1.5 text-xs text-gray-500 italic">Empty - Returned to inventory</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}

                              {/* GRAND TOTAL */}
                              <div className="border-t border-gray-200 pt-2.5 mt-1">
                                <div className="flex justify-between items-center text-sm font-bold">
                                  <span>Net Transaction Amount:</span>
                                  <span className={selectedTransaction.totalAmount >= 0 ? 'text-gray-900' : 'text-green-600'}>
                                    {formatCurrency(selectedTransaction.totalAmount)}
                                  </span>
                                </div>
                                {(buybackItems.length > 0 || discountTotal > 0) && saleItems.length > 0 && (
                                  <div className="text-[11px] text-gray-500 mt-0.5">
                                    Sale ({formatCurrency(saleTotal)})
                                    {buybackTotal > 0 ? ` - Buyback Credit (${formatCurrency(buybackTotal)})` : ''}
                                    {discountTotal > 0 ? ` - Discount (${formatCurrency(discountTotal)})` : ''}
                                    {' = '}
                                    {formatCurrency(saleTotal - buybackTotal - discountTotal)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })()
                      ) : (
                        <p className="text-xs text-gray-500 text-center py-3">No items in this transaction</p>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {selectedTransaction && (
        <UndoTransactionModal
          open={showUndoModal}
          title="Undo Transaction"
          subtitle="Full entry undo: reversing balance, inventory & cylinder counts"
          description="This will reverse all balance changes, return inventory items, update cylinder counts, and mark this transaction as voided for audit history."
          summaryRows={[
            { label: 'Undoing', value: 'Entire Transaction', highlight: true },
            { label: 'Bill No.', value: selectedTransaction.billSno || 'N/A' },
            { label: 'Type', value: selectedTransaction.transactionType },
            { label: 'Amount', value: formatCurrency(selectedTransaction.totalAmount) },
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
