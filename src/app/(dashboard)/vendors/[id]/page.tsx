"use client";

import { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  ArrowLeftIcon,
  PlusIcon,
  CurrencyDollarIcon,
  ShoppingCartIcon,
  BanknotesIcon,
  TrashIcon,
  PencilIcon,
  DocumentArrowDownIcon,
  ArrowUturnLeftIcon,
  ExclamationTriangleIcon,
  XMarkIcon,
  EllipsisVerticalIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import {
  isVendorBalanceDiscountPayment,
  VENDOR_BALANCE_DISCOUNT_METHOD,
  VENDOR_BALANCE_DISCOUNT_REF,
  vendorBalanceDiscountDescription,
} from '@/lib/vendor-balance-discount';
import VendorPaymentModal from '@/components/VendorPaymentModal';
import VendorExportModal from '@/components/VendorExportModal';
import { generateCylinderTypeFromCapacity } from '@/lib/cylinder-utils';
import { CustomSelect } from '@/components/ui/select-custom';
import { buildCylinderVariantKey, parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { PAYMENT_METHOD_OPTIONS, formatPaymentMethodLabel } from '@/lib/payment-methods';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import {
  combineLocalDateAndTime,
  nowLocalTime,
  todayLocalDate,
} from '@/lib/financial-period';
import {
  getVendorItemFormGuidance,
  isCylinderPurchaseCategory,
  isGasPurchaseCategory,
} from '@/lib/vendor-categories';
import { VendorDetailSkeleton } from '@/components/skeletons';

interface Vendor {
  id: string;
  vendorCode: string;
  name: string;
  companyName?: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  category: {
    id: string;
    name: string;
    slug?: string;
  };
  items: VendorItem[];
  purchases: Purchase[];
  purchase_entries?: any[];
  payments?: any[];
  inventories?: any[];
  financialSummary: {
    totalPurchases: number;
    totalPaid: number;
    totalDiscounts?: number;
    totalSettled?: number;
    outstandingBalance: number;
    cashIn: number;
    cashOut: number;
    netBalance: number;
  };
  creditBalance?: number;
}

interface VendorItem {
  id: string;
  name: string;
  description?: string;
  category: string;
  defaultUnit: string;
}

interface Purchase {
  id: string;
  purchaseDate: string;
  invoiceNumber?: string;
  totalAmount: number;
  paidAmount: number;
  balanceAmount: number;
  paymentStatus: string;
  items: PurchaseItem[];
  payments: Payment[];
}

interface PurchaseItem {
  id: string;
  itemName: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  cylinderCodes?: string;
  status?: string;
}

interface Payment {
  id: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
}

interface DirectPayment {
  id: string;
  amount: number;
  paymentDate: string;
  createdAt?: string;
  method: string;
  reference?: string;
  description?: string;
  status: string;
}

// Utility function to normalize category names for case sensitivity
const normalizeCategoryName = (category: string): string => {
  const normalized = category.toLowerCase().trim();

  // Handle common variations
  if (normalized === 'stove' || normalized === 'stoves') {
    return 'Stoves';
  } else if (normalized === 'regulator' || normalized === 'regulators') {
    return 'Regulators';
  } else if (normalized === 'valve' || normalized === 'valves') {
    return 'Valves';
  } else if (normalized === 'pipe' || normalized === 'pipes' || normalized === 'gas pipe' || normalized === 'gas pipes') {
    return 'Gas Pipes';
  } else {
    // Capitalize first letter for other categories
    return category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();
  }
};

export default function VendorDetailPage() {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const params = useParams();
  const router = useRouter();
  const { data: session } = useSession();
  const vendorId = params?.id as string;

  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'purchases' | 'items' | 'financial'>('purchases');

  // Financial report state
  const [reportPeriod, setReportPeriod] = useState('all');
  const [financialReport, setFinancialReport] = useState<any>(null);

  // Purchase entries filter state
  const [purchaseFilter, setPurchaseFilter] = useState('all');

  // Payment modal state
  const { options: paymentMethodOptions, formatLabel: formatWalletLabel } = usePaymentWallets();
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedInvoiceNumber, setSelectedInvoiceNumber] = useState<string | null>(null);
  const [selectedEntryTotal, setSelectedEntryTotal] = useState<number | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [directPayments, setDirectPayments] = useState<DirectPayment[]>([]);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmationName, setDeleteConfirmationName] = useState('');

  // Clear records state (Super Admin only)
  const [showClearRecordsModal, setShowClearRecordsModal] = useState(false);
  const [clearRecordsReason, setClearRecordsReason] = useState('');
  const [confirmVendorNameInput, setConfirmVendorNameInput] = useState('');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [clearingRecords, setClearingRecords] = useState(false);
  const [clearRecordsError, setClearRecordsError] = useState<string | null>(null);

  // Undo purchase / payment state (admin-only)
  const [showUndoModal, setShowUndoModal] = useState(false);
  const [undoTarget, setUndoTarget] = useState<any | null>(null);

  // Vendor net-balance discount modal state (Gas Purchase vendors when You Owe > 0)
  const [showBalanceDiscountModal, setShowBalanceDiscountModal] = useState(false);
  const [balanceDiscountAmount, setBalanceDiscountAmount] = useState('');
  const [balanceDiscountReason, setBalanceDiscountReason] = useState('');
  const [balanceDiscountDate, setBalanceDiscountDate] = useState(todayLocalDate);
  const [balanceDiscountTime, setBalanceDiscountTime] = useState(nowLocalTime);
  const [submittingBalanceDiscount, setSubmittingBalanceDiscount] = useState(false);
  const [balanceDiscountError, setBalanceDiscountError] = useState<string | null>(null);

  // Undo balance discount state (Financial Report -> Payment History)
  const [undoDiscountTarget, setUndoDiscountTarget] = useState<DirectPayment | null>(null);
  const [undoDiscountReason, setUndoDiscountReason] = useState('');
  const [undoDiscountSubmitting, setUndoDiscountSubmitting] = useState(false);
  const [undoDiscountError, setUndoDiscountError] = useState<string | null>(null);
  const [undoMode, setUndoMode] = useState<'payment' | 'purchase'>('purchase');
  const [undoReason, setUndoReason] = useState('');
  const [undoSubmitting, setUndoSubmitting] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  // Edit vendor state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editFormData, setEditFormData] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: ''
  });

  // Edit vendor item state
  const [showEditItemModal, setShowEditItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState<any>(null);
  const [editItemFormData, setEditItemFormData] = useState({
    name: '',
    description: '',
    category: ''
  });
  const [editItemError, setEditItemError] = useState<string | null>(null);

  // Purchase form state
  const [showPurchaseForm, setShowPurchaseForm] = useState(false);
  const [submittingPurchase, setSubmittingPurchase] = useState(false);
  const isSubmittingPurchaseRef = useRef(false);

  // Gas purchase state
  // Dynamic cylinder types - handles any cylinder type from the database
  const [emptyCylinders, setEmptyCylinders] = useState<Record<string, Array<{ id: string, code: string, cylinderType: string, typeName?: string | null, capacity?: any, variantKey: string }>>>({});
  const [selectedCylinders, setSelectedCylinders] = useState<{
    domestic: string[];
    standard: string[];
    commercial: string[];
  }>({
    domestic: [],
    standard: [],
    commercial: []
  });

  // Default cylinder purchase items for Cylinder Purchase category
  const defaultCylinderItems = [
    { itemName: 'Domestic (11.8kg) Cylinder', quantity: 0, unitPrice: 0, totalPrice: 0, status: 'EMPTY' },
    { itemName: 'Standard (15kg) Cylinder', quantity: 0, unitPrice: 0, totalPrice: 0, status: 'EMPTY' },
    { itemName: 'Commercial (45.4kg) Cylinder', quantity: 0, unitPrice: 0, totalPrice: 0, status: 'EMPTY' }
  ];



  // Default vaporizer purchase items for Vaporizer Purchase category
  const defaultVaporizerItems = [
    { itemName: '20kg Vaporiser', quantity: 0, unitPrice: 0, totalPrice: 0 },
    { itemName: '30kg Vaporiser', quantity: 0, unitPrice: 0, totalPrice: 0 },
    { itemName: '40kg Vaporiser', quantity: 0, unitPrice: 0, totalPrice: 0 }
  ];

  // Default accessories purchase items for Accessories Purchase category
  const defaultAccessoriesItems = [
    { itemName: 'Regulator', quantity: 0, unitPrice: 0, totalPrice: 0 },
    { itemName: 'Stove', quantity: 0, unitPrice: 0, totalPrice: 0 },
    { itemName: 'Pipe', quantity: 0, unitPrice: 0, totalPrice: 0 }
  ];

  const [purchaseItems, setPurchaseItems] = useState<any[]>([]);


  // Helper function to get items for display
  const getDisplayItems = () => {
    // Use purchaseItems if it has items (FIRST PRIORITY)
    if (purchaseItems.length > 0) {
      return purchaseItems;
    }

    // For accessories purchase, use empty items (don't use vendor inventory)
    if (vendor?.category?.slug === 'accessories_purchase') {
      return [{ itemName: '', category: '', quantity: 0, unitPrice: 0, totalPrice: 0, cylinderCodes: '' }];
    }

    // For gas purchase, always start with one empty item row
    if (vendor?.category?.slug === 'gas_purchase') {
      return [{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }];
    }

    // For cylinder purchase, always start with one empty item row (matching gas purchase behavior)
    if (isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
      return [{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '', status: 'EMPTY' }];
    }

    // For vaporizer purchase, start with one empty item row (matching cylinder purchase behavior)
    if (vendor?.category?.slug === 'vaporizer_purchase') {
      return [{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }];
    }

    // For other categories (valves, etc.), start with one empty item row
    // Users can add items via the "Add Item" button or select from dropdown
    // Final fallback - one empty item row for generic form
    return [{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }];
  };

  const [vendorItems, setVendorItems] = useState<Array<{ id: string, name: string, category: string, description?: string }>>([]);
  const [purchaseFormData, setPurchaseFormData] = useState({
    invoiceNumber: '',
    notes: '',
    date: todayLocalDate(),
    time: nowLocalTime(),
    paidAmount: 0,
    paymentMethod: 'CASH' as string
  });
  // Price per 11.8kg for gas purchase - used to calculate unit prices for all cylinder types
  const [pricePer11_8kg, setPricePer11_8kg] = useState<number>(0);
  // State for user-adjusted grand total (null = auto-calculated from items)
  const [grandTotalInput, setGrandTotalInput] = useState<string | null>(null);

  // Helper to calculate total purchase amount with 2-decimal precision (no whole-rupee roundoff)
  const calculatePurchaseTotal = (): number => {
    const sum = purchaseItems.reduce((acc, item) => acc + Number(item.totalPrice || 0), 0);
    return Math.round(sum * 100) / 100;
  };

  // Effective grand total reflects manual user adjustment if provided, otherwise sum of items
  const effectiveGrandTotal = grandTotalInput !== null && grandTotalInput !== ''
    ? (parseFloat(grandTotalInput) || 0)
    : calculatePurchaseTotal();

  // Calculate unit price based on price per 11.8kg and cylinder capacity
  // Helper to extract capacity from item name
  const getCapacityFromItemName = (itemName: string): number => {
    if (!itemName) return 0;
    const match = itemName.toLowerCase().match(/(\d+\.?\d*)\s*kg/i);
    return match ? parseFloat(match[1]) : 0;
  };

  // Calculate unit price based on price per 11.8kg and cylinder capacity
  const calculateUnitPriceFromBase = (itemName: string, basePrice: number): number => {
    if (!itemName || !basePrice || basePrice <= 0) return 0;

    const capacity = getCapacityFromItemName(itemName);

    if (capacity > 0) {
      // Calculate proportional price: (capacity / 11.8) * basePrice
      const calculatedPrice = (capacity / 11.8) * basePrice;
      // Retain 2-decimal precision (e.g. 5783.90) so multiplying by quantity does not accumulate rounding error
      return Math.round(calculatedPrice * 100) / 100;
    }

    return 0;
  };

  // Update unit prices for all items when base price changes
  const updateUnitPricesFromBase = (basePrice: number) => {
    if (!isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
      return;
    }

    // Reset custom grand total override when base price changes
    setGrandTotalInput(null);

    setPurchaseItems((prev) =>
      prev.map((item) => {
        if (item.itemName && item.itemName.trim()) {
          const calculatedPrice = calculateUnitPriceFromBase(item.itemName, basePrice);
          // For gas purchase, price per item = (quantity * unitPrice) retaining 2-decimal precision (no whole-rupee roundoff)
          const totalPrice = Math.round(Number(item.quantity) * calculatedPrice * 100) / 100;

          return {
            ...item,
            unitPrice: calculatedPrice,
            totalPrice: totalPrice
          };
        }
        return item;
      })
    );
  };
  const [usedCodes, setUsedCodes] = useState<Set<string>>(new Set());

  // Auto-populate purchase items when vendor items are loaded

  // Item form state
  const [showItemForm, setShowItemForm] = useState(false);
  const [itemFormData, setItemFormData] = useState({
    name: '',
    description: '',
    category: ''
  });
  const [itemFormError, setItemFormError] = useState<string | null>(null);
  const itemGuidance = getVendorItemFormGuidance(
    vendor?.category?.slug,
    vendor?.category?.name
  );

  useEffect(() => {
    fetchVendor();
    fetchVendorItems();
  }, [vendorId]);

  useEffect(() => {
    if (activeTab === 'financial') {
      fetchFinancialReport();
      fetchDirectPayments();
    }
  }, [activeTab, reportPeriod]);

  // Auto-update paid amount to match grand total when purchase items or grand total change
  useEffect(() => {
    setPurchaseFormData(prev => ({
      ...prev,
      paidAmount: effectiveGrandTotal
    }));
  }, [effectiveGrandTotal]);

  // Initialize purchase items based on vendor category
  useEffect(() => {
    // Only run if vendor is loaded
    if (!vendor) {
      return;
    }

    // For gas purchase, always start with one empty row
    // This allows users to select from vendor items dynamically
    if (vendor?.category?.slug === 'gas_purchase') {
      // Always start with one empty item row
      setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }]);
      // Fetch empty cylinders when form is initialized for gas purchase
      fetchEmptyCylinders();
    } else if (isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
      // For cylinder purchase, always start with one empty item row (matching gas purchase behavior)
      setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '', status: 'EMPTY' }]);
    } else if (vendor?.category?.slug === 'accessories_purchase') {
      // For accessories, start with empty item
      setPurchaseItems([{ itemName: '', category: '', quantity: 0, unitPrice: 0, totalPrice: 0, cylinderCodes: '' }]);
    } else if (vendorItems.length > 0) {
      // For other categories, use vendor items if available
      const mappedItems = vendorItems.map(item => ({
        itemName: item.name,
        quantity: 0,
        unitPrice: 0,
        totalPrice: 0,
        status: 'EMPTY',
        category: item.category || '',
        cylinderCodes: ''
      }));
      setPurchaseItems(mappedItems);
    } else {
      // Fallback to hardcoded items if no vendor items
      if (vendor?.category?.slug === 'vaporizer_purchase') {
        // Start with one empty item row (matching cylinder purchase behavior)
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
      } else {
        // Generic form (valves, etc.) - start with one empty item row
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
      }
    }
  }, [vendor, vendorItems]);

  // Force re-render when vendor changes
  useEffect(() => {
    if (vendor && purchaseItems.length === 0) {
      if (isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '', status: 'EMPTY' }]);
      } else if (vendor?.category?.slug === 'gas_purchase') {
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }]);
        // Reset price per 11.8kg
        setPricePer11_8kg(0);
      } else if (vendor?.category?.slug === 'vaporizer_purchase') {
        // Start with one empty item row (matching cylinder purchase behavior)
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
      } else if (vendor?.category?.slug === 'accessories_purchase') {
        setPurchaseItems([...defaultAccessoriesItems]);
      }
    }
  }, [vendor, purchaseItems.length]);

  // Refetch empty cylinders when gas purchase items change (itemName selected)
  useEffect(() => {
    if (isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '') && showPurchaseForm) {
      const hasItemSelected = purchaseItems.some(item => item.itemName && item.itemName.trim());
      if (hasItemSelected) {
        // Debounce the fetch to avoid too many calls
        const timeoutId = setTimeout(() => {
          fetchEmptyCylinders();
        }, 300);
        return () => clearTimeout(timeoutId);
      }
    }
  }, [purchaseItems.map(item => item.itemName).join(','), showPurchaseForm, vendor?.category?.slug]);

  const fetchVendor = async () => {
    try {
      const response = await fetch(`/api/vendors/${vendorId}`);
      if (!response.ok) throw new Error('Failed to fetch vendor');
      const data = await response.json();
      setVendor(data.vendor);
    } catch (error) {
      console.error('Error fetching vendor:', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchEmptyCylinders = async () => {
    try {
      const response = await fetch('/api/inventory/empty-cylinders');
      if (!response.ok) throw new Error('Failed to fetch empty cylinders');
      const data = await response.json();
      setEmptyCylinders(data.cylinders || {});
      return data.cylinders || {}; // Return the data for validation
    } catch (error) {
      console.error('Error fetching empty cylinders:', error);
      setEmptyCylinders({});
      return {};
    }
  };

  const fetchVendorItems = async () => {
    try {
      const response = await fetch(`/api/vendors/${vendorId}/items`);
      if (!response.ok) throw new Error('Failed to fetch vendor items');
      const data = await response.json();
      setVendorItems(data.items || []);
    } catch (error) {
      console.error('Error fetching vendor items:', error);
    }
  };

  const fetchFinancialReport = async () => {
    try {
      const response = await fetch(
        `/api/vendors/${vendorId}/financial-report?period=${reportPeriod}`
      );
      if (!response.ok) throw new Error('Failed to fetch report');
      const data = await response.json();
      setFinancialReport(data.report);
    } catch (error) {
      console.error('Error fetching financial report:', error);
    }
  };

  const fetchDirectPayments = async () => {
    try {
      const response = await fetch(`/api/vendors/${vendorId}/direct-payments?t=${Date.now()}`);
      if (!response.ok) throw new Error('Failed to fetch payments');
      const data = await response.json();
      setDirectPayments(data.payments || []);
    } catch (error) {
      console.error('Error fetching direct payments:', error);
    }
  };

  // Group purchase entries by invoice number (memoized so form input does not recompute entry allocation)
  const groupedPurchaseEntries = useMemo(() => {
    if (!vendor?.purchase_entries) return [];

    const now = new Date();
    const filtered = vendor.purchase_entries.filter(entry => {
      const entryDate = new Date(entry.purchaseDate);

      switch (purchaseFilter) {
        case 'today':
          return entryDate.toDateString() === now.toDateString();
        case 'week':
          const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          return entryDate >= weekAgo;
        case 'twoWeeks':
          const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
          return entryDate >= twoWeeksAgo;
        case 'month':
          const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          return entryDate >= monthAgo;
        case 'twoMonths':
          const twoMonthsAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
          return entryDate >= twoMonthsAgo;
        case 'sixMonths':
          const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
          return entryDate >= sixMonthsAgo;
        case 'year':
          const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
          return entryDate >= yearAgo;
        default:
          return true;
      }
    });

    // 1. Group entries by invoice number
    const grouped = filtered.reduce((acc, entry) => {
      const invoiceNumber = entry.invoiceNumber || `no-invoice-${entry.id}`;
      if (!acc[invoiceNumber]) {
        acc[invoiceNumber] = {
          id: entry.id, // Use first entry's ID as the group ID
          invoiceNumber: entry.invoiceNumber,
          purchaseDate: entry.purchaseDate,
          status: entry.status,
          notes: entry.notes || entry.purchaseBatch?.notes || null,
          items: [],
          totalPrice: 0,
          purchaseBatchId: entry.purchaseBatchId || entry.purchaseBatch?.id || null,
          purchaseBatch: entry.purchaseBatch || null,
          payments: [] as any[],
          totalPaid: 0,
          amountDue: 0,
        };
      }
      acc[invoiceNumber].items.push(entry);
      acc[invoiceNumber].totalPrice += Number(entry.totalPrice);
      // Use the earliest date if multiple dates exist
      if (new Date(entry.purchaseDate) < new Date(acc[invoiceNumber].purchaseDate)) {
        acc[invoiceNumber].purchaseDate = entry.purchaseDate;
      }
      // Prefer batch metadata from any linked row
      if (!acc[invoiceNumber].purchaseBatch && entry.purchaseBatch) {
        acc[invoiceNumber].purchaseBatch = entry.purchaseBatch;
        acc[invoiceNumber].purchaseBatchId = entry.purchaseBatch.id;
      }
      if (!acc[invoiceNumber].notes && (entry.notes || entry.purchaseBatch?.notes)) {
        acc[invoiceNumber].notes = entry.notes || entry.purchaseBatch?.notes;
      }
      // Cancelled/undone wins over other statuses for display
      if (entry.status === 'CANCELLED' || entry.purchaseBatch?.status === 'UNDONE') {
        acc[invoiceNumber].status = 'CANCELLED';
      }
      return acc;
    }, {} as Record<string, any>);

    const purchaseList: any[] = Object.values(grouped);

    // 2. Prepare payment pool from completed payments
    const completedPayments = (vendor.payments || [])
      .filter((p: any) => p.status === 'COMPLETED')
      .map((p: any) => ({
        ...p,
        remainingAmount: Number(p.amount || 0),
      }));

    // 3. Pass 1: Explicit matching (by purchaseBatchId or invoiceNumber in description)
    purchaseList.forEach((purchase) => {
      if (purchase.status === 'CANCELLED') return;

      completedPayments.forEach((p) => {
        if (p.remainingAmount <= 0) return;

        const isExplicitBatchMatch =
          purchase.purchaseBatchId &&
          p.purchaseBatchId &&
          p.purchaseBatchId === purchase.purchaseBatchId;

        const isExplicitInvoiceMatch =
          purchase.invoiceNumber &&
          p.description &&
          p.description.toLowerCase().includes(purchase.invoiceNumber.toLowerCase());

        if (isExplicitBatchMatch || isExplicitInvoiceMatch) {
          const needed = Math.max(0, purchase.totalPrice - purchase.totalPaid);
          if (needed > 0) {
            const take = Math.min(needed, p.remainingAmount);
            purchase.totalPaid += take;
            p.remainingAmount -= take;
            purchase.payments.push({
              ...p,
              allocatedAmount: take,
            });
          }
        }
      });
    });

    // 4. Pass 2: FIFO allocation of remaining unallocated payments to oldest active purchases
    const activePurchasesChronological = purchaseList
      .filter((p) => p.status !== 'CANCELLED')
      .sort((a, b) => new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime());

    activePurchasesChronological.forEach((purchase) => {
      const needed = Math.max(0, purchase.totalPrice - purchase.totalPaid);
      if (needed <= 0) return;

      completedPayments.forEach((p) => {
        if (p.remainingAmount <= 0) return;

        const take = Math.min(Math.max(0, purchase.totalPrice - purchase.totalPaid), p.remainingAmount);
        if (take > 0) {
          purchase.totalPaid += take;
          p.remainingAmount -= take;
          purchase.payments.push({
            ...p,
            allocatedAmount: take,
          });
        }
      });
    });

    // 5. Finalize status and amountDue for each purchase
    purchaseList.forEach((purchase) => {
      purchase.amountDue = Math.max(0, purchase.totalPrice - purchase.totalPaid);
      if (purchase.status !== 'CANCELLED') {
        if (purchase.amountDue <= 10) {
          purchase.status = 'PAID';
        } else if (purchase.totalPaid > 0) {
          purchase.status = 'PARTIAL';
        } else {
          purchase.status = 'PENDING';
        }
      }
    });

    // Sort by date descending (newest first) for UI display
    return purchaseList.sort((a: any, b: any) =>
      new Date(b.purchaseDate).getTime() - new Date(a.purchaseDate).getTime()
    );
  }, [vendor?.purchase_entries, vendor?.payments, purchaseFilter]);

  const latestVendorPayment = useMemo(() => {
    if (!vendor?.payments || vendor.payments.length === 0) return null;
    return [...vendor.payments].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )[0];
  }, [vendor?.payments]);

  const getGroupedPurchaseEntries = () => groupedPurchaseEntries;

  const isAdminUser =
    session?.user?.role === 'ADMIN' || session?.user?.role === 'SUPER_ADMIN';

  const getPaymentsForPurchase = (purchase: any) => {
    if (purchase.payments && Array.isArray(purchase.payments) && purchase.payments.length > 0) {
      return purchase.payments;
    }
    if (!vendor?.payments) return [];
    return vendor.payments.filter((payment) => {
      if (
        purchase.purchaseBatchId &&
        payment.purchaseBatchId &&
        payment.purchaseBatchId === purchase.purchaseBatchId
      ) {
        return true;
      }
      return purchase.invoiceNumber
        ? payment.description?.includes(purchase.invoiceNumber)
        : false;
    });
  };

  const getSortedActivePaymentsForPurchase = (purchase: any) => {
    if (!purchase || purchase.status === 'CANCELLED') return [];
    const list = getPaymentsForPurchase(purchase).filter(
      (p: any) => !p.status || p.status === 'COMPLETED'
    );
    return [...list].sort((a: any, b: any) => {
      const dateDiff =
        new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime();
      if (dateDiff !== 0) return dateDiff;
      return (
        new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
    });
  };

  const openUndoModal = (purchase: any) => {
    const activePayments = getSortedActivePaymentsForPurchase(purchase);
    setUndoTarget(purchase);
    setUndoMode(activePayments.length > 0 ? 'payment' : 'purchase');
    setUndoReason('');
    setUndoError(null);
    setShowUndoModal(true);
  };

  const handleUndoPurchase = async () => {
    const targetIdentifier =
      undoTarget?.purchaseBatchId ||
      undoTarget?.invoiceNumber ||
      undoTarget?.items?.[0]?.id ||
      undoTarget?.id;

    if (!targetIdentifier) {
      setUndoError('This purchase cannot be undone.');
      return;
    }
    const reason = undoReason.trim();
    if (!reason) {
      setUndoError(
        undoMode === 'payment'
          ? 'Please provide a reason for undoing this payment.'
          : 'Please provide a reason for undoing this purchase.'
      );
      return;
    }

    const activePayments = getSortedActivePaymentsForPurchase(undoTarget);
    const effectiveMode =
      undoMode === 'payment' && activePayments.length > 0 ? 'payment' : 'purchase';
    const latestPayment = effectiveMode === 'payment' ? activePayments[0] : null;

    setUndoSubmitting(true);
    setUndoError(null);
    try {
      const response = await fetch(
        `/api/vendors/${vendorId}/purchases/${encodeURIComponent(targetIdentifier)}/undo`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            effectiveMode === 'payment' && latestPayment
              ? { mode: 'payment', paymentId: latestPayment.id, reason }
              : { mode: 'purchase', reason }
          ),
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          data.error ||
          (effectiveMode === 'payment'
            ? 'Failed to undo payment'
            : 'Failed to undo purchase')
        );
      }

      setShowUndoModal(false);
      setUndoTarget(null);
      setUndoReason('');
      await fetchVendor();
      await fetchDirectPayments();
      await fetchFinancialReport();
    } catch (error) {
      setUndoError(
        error instanceof Error
          ? error.message
          : effectiveMode === 'payment'
            ? 'Failed to undo payment'
            : 'Failed to undo purchase'
      );
    } finally {
      setUndoSubmitting(false);
    }
  };

  const getVendorOwedRupees = () => {
    const net = Number(vendor?.financialSummary?.netBalance || 0);
    if (!Number.isFinite(net) || net >= 0) return 0;
    return Math.round(Math.abs(net));
  };

  const handleBalanceDiscountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const owed = getVendorOwedRupees();
    const amount = Math.round(parseFloat(balanceDiscountAmount));
    if (!Number.isFinite(amount) || amount <= 0) {
      setBalanceDiscountError('Please enter a discount amount of at least Rs 1.');
      return;
    }
    if (owed <= 0) {
      setBalanceDiscountError('Discount can only be added when you owe a balance to this vendor.');
      return;
    }
    if (amount > owed) {
      setBalanceDiscountError(
        `Discount cannot be more than the owed balance of ${formatCurrency(owed)}.`
      );
      return;
    }
    if (!balanceDiscountDate) {
      setBalanceDiscountError('Please select a date for the discount.');
      return;
    }

    setSubmittingBalanceDiscount(true);
    setBalanceDiscountError(null);
    try {
      const paymentDateTime = combineLocalDateAndTime(
        balanceDiscountDate,
        balanceDiscountTime
      ).toISOString();

      const response = await fetch(`/api/vendors/${vendorId}/direct-payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount,
          paymentDate: paymentDateTime,
          method: VENDOR_BALANCE_DISCOUNT_METHOD,
          reference: VENDOR_BALANCE_DISCOUNT_REF,
          description: vendorBalanceDiscountDescription(balanceDiscountReason),
          reason: balanceDiscountReason.trim(),
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || 'Failed to record balance discount');
      }

      setShowBalanceDiscountModal(false);
      setBalanceDiscountAmount('');
      setBalanceDiscountReason('');
      setBalanceDiscountDate(todayLocalDate());
      setBalanceDiscountTime(nowLocalTime());
      await fetchVendor();
      await fetchDirectPayments();
      await fetchFinancialReport();
    } catch (err) {
      setBalanceDiscountError(
        err instanceof Error ? err.message : 'Failed to record balance discount'
      );
    } finally {
      setSubmittingBalanceDiscount(false);
    }
  };

  const handleUndoBalanceDiscount = async () => {
    if (!undoDiscountTarget) return;
    const reason = undoDiscountReason.trim();
    if (!reason) {
      setUndoDiscountError('Please provide a reason for undoing this balance discount.');
      return;
    }

    setUndoDiscountSubmitting(true);
    setUndoDiscountError(null);
    try {
      const response = await fetch(`/api/vendors/${vendorId}/direct-payments`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentId: undoDiscountTarget.id,
          reason,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || 'Failed to undo balance discount');
      }

      setUndoDiscountTarget(null);
      setUndoDiscountReason('');
      await fetchVendor();
      await fetchDirectPayments();
      await fetchFinancialReport();
    } catch (err) {
      setUndoDiscountError(
        err instanceof Error ? err.message : 'Failed to undo balance discount'
      );
    } finally {
      setUndoDiscountSubmitting(false);
    }
  };

  // Keep the old function name for backward compatibility
  const getFilteredPurchaseEntries = getGroupedPurchaseEntries;

  // Filter payment history based on selected report period
  const getFilteredPaymentHistory = () => {
    if (!directPayments) return [];

    const now = new Date();
    const filtered = directPayments.filter(payment => {
      const paymentDate = new Date(payment.paymentDate);

      switch (reportPeriod) {
        case 'daily':
          return paymentDate.toDateString() === now.toDateString();
        case 'weekly':
          const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          return paymentDate >= weekAgo;
        case 'twoWeeks':
          const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
          return paymentDate >= twoWeeksAgo;
        case 'monthly':
          const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          return paymentDate >= monthAgo;
        case 'twoMonths':
          const twoMonthsAgo = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
          return paymentDate >= twoMonthsAgo;
        case 'sixMonths':
          const sixMonthsAgo = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
          return paymentDate >= sixMonthsAgo;
        case 'yearly':
          const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
          return paymentDate >= yearAgo;
        default:
          return true;
      }
    });

    return filtered;
  };

  const handlePaymentSuccess = () => {
    setSelectedInvoiceNumber(null);
    setSelectedEntryTotal(null);
    fetchVendor();
    fetchFinancialReport();
    fetchDirectPayments();
  };

  const handleEditVendor = async (e: React.FormEvent) => {
    e.preventDefault();

    try {
      const response = await fetch(`/api/vendors/${vendorId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editFormData.name,
          contactPerson: editFormData.contactPerson,
          phone: editFormData.phone,
          email: editFormData.email,
          address: editFormData.address
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to update vendor');
      }

      // Refresh vendor data
      await fetchVendor();

      // Close modal
      setShowEditModal(false);

      alert('Vendor updated successfully!');
    } catch (error) {
      console.error('Error updating vendor:', error);
      alert('Failed to update vendor');
    }
  };

  const handleDeleteVendor = async () => {
    const netBalance = Math.round(Number(vendor?.financialSummary?.netBalance || 0) * 100) / 100;
    if (netBalance !== 0) {
      alert(`Cannot delete vendor with an unsettled balance of ${formatCurrency(netBalance)}. Please settle all balances or clear test records first.`);
      return;
    }

    // Get the vendor name to match
    const vendorName = vendor?.name || vendor?.companyName || '';

    // Validate that the confirmation name matches
    if (deleteConfirmationName.trim().toLowerCase() !== vendorName.trim().toLowerCase()) {
      alert('Vendor name does not match. Please type the exact vendor name to confirm deletion.');
      return;
    }

    try {
      const response = await fetch(`/api/vendors?id=${vendorId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        const error = await response.json();
        alert(error.error || 'Failed to delete vendor');
        return;
      }

      // Reset confirmation state
      setDeleteConfirmationName('');
      setShowDeleteConfirm(false);

      // Redirect back to the category page
      router.push(`/vendors/category/${vendor?.category.id}`);
    } catch (error) {
      console.error('Error deleting vendor:', error);
      alert('Failed to delete vendor');
    }
  };

  const handleClearVendorRecords = async (e: React.FormEvent) => {
    e.preventDefault();
    const vendorName = vendor?.name || vendor?.companyName || '';
    if (!vendorName || confirmVendorNameInput.trim().toLowerCase() !== vendorName.trim().toLowerCase()) {
      setClearRecordsError(`Please type the exact vendor name "${vendorName}" to confirm.`);
      return;
    }

    if (!clearRecordsReason || clearRecordsReason.trim().length < 5) {
      setClearRecordsError('Please provide a valid reason (minimum 5 characters).');
      return;
    }

    setClearingRecords(true);
    setClearRecordsError(null);

    try {
      const response = await fetch(`/api/vendors/${vendorId}/clear-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: clearRecordsReason.trim() }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to clear vendor records');
      }

      setShowClearRecordsModal(false);
      setClearRecordsReason('');
      setConfirmVendorNameInput('');
      await fetchVendor();

      alert('All vendor records cleared successfully. Purchases, payments, and balances reset to 0.');
    } catch (err) {
      setClearRecordsError(err instanceof Error ? err.message : 'Failed to clear vendor records');
    } finally {
      setClearingRecords(false);
    }
  };

  const handleEditItem = (item: any) => {
    setEditingItem(item);
    setEditItemFormData({
      name: item.name || '',
      description: item.description || '',
      category: item.category || ''
    });
    setEditItemError(null);
    setShowEditItemModal(true);
  };

  const handleUpdateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = editItemFormData.name.trim();
    const trimmedCategory = editItemFormData.category.trim();

    if (!trimmedName) {
      setEditItemError('Item name is required.');
      return;
    }
    if (itemGuidance.requireCategory && !trimmedCategory) {
      setEditItemError('Both item name and category are required for this vendor category.');
      return;
    }

    setEditItemError(null);
    try {
      const response = await fetch(`/api/vendors/${vendorId}/items/${editingItem.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...editItemFormData,
          name: trimmedName,
          category: trimmedCategory,
        })
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || error.message || 'Failed to update item');
      }

      // Refresh vendor data
      await fetchVendor();
      fetchVendorItems();

      // Close modal
      setShowEditItemModal(false);
      setEditingItem(null);
    } catch (error) {
      console.error('Error updating item:', error);
      setEditItemError(error instanceof Error ? error.message : 'Failed to update item');
    }
  };

  const handleDeleteItem = async (itemId: string) => {
    const ok = await confirm({
      title: 'Delete item',
      description: 'Are you sure you want to delete this item?',
      confirmLabel: 'OK',
      cancelLabel: 'Cancel',
      variant: 'destructive',
    });
    if (!ok) {
      return;
    }

    try {
      const response = await fetch(`/api/vendors/${vendorId}/items/${itemId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Failed to delete item');
      }

      // Refresh vendor data
      await fetchVendor();
    } catch (error) {
      console.error('Error deleting item:', error);
      alert('Failed to delete item');
    }
  };


  const generateInvoiceNumber = async () => {
    try {
      const response = await fetch('/api/vendors/invoice-sequence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include', // Include session cookies
        body: JSON.stringify({
          vendorId: vendorId,
          categorySlug: vendor?.category?.slug
        })
      });

      if (!response.ok) {
        console.error('Invoice generation failed:', response.status, response.statusText);
        throw new Error('Failed to generate invoice number');
      }

      const data = await response.json();
      console.log('Generated invoice number:', data.invoiceNumber);
      return data.invoiceNumber;
    } catch (error) {
      console.error('Error generating invoice number:', error);
      // Fallback to timestamp-based generation
      const timestamp = Date.now().toString().slice(-8);
      const prefix = vendor?.category?.slug === 'cylinder_purchase' ? 'CYL' :
        vendor?.category?.slug === 'gas_purchase' ? 'GAS' :
          vendor?.category?.slug === 'vaporizer_purchase' ? 'VAP' :
            vendor?.category?.slug === 'accessories_purchase' ? 'ACC' :
              vendor?.category?.slug === 'valves_purchase' ? 'VAL' : 'VEN';
      const fallbackInvoice = `${prefix}-${timestamp}`;
      console.log('Using fallback invoice number:', fallbackInvoice);
      return fallbackInvoice;
    }
  };

  const handleOpenPurchaseForm = async () => {
    const invoiceNumber = await generateInvoiceNumber();
    setPurchaseFormData({
      invoiceNumber: invoiceNumber,
      notes: '',
      date: todayLocalDate(),
      time: nowLocalTime(),
      paidAmount: 0,
      paymentMethod: 'CASH'
    });
    setUsedCodes(new Set()); // Reset used codes for new form
    setGrandTotalInput(null); // Reset custom grand total

    // Initialize with one empty item for gas purchase, or reset to trigger auto-population for others
    if (vendor?.category?.slug === 'gas_purchase') {
      setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }]);
      // Reset price per 11.8kg when opening form
      setPricePer11_8kg(0);
      // Fetch empty cylinders when opening gas purchase form
      fetchEmptyCylinders();
    } else if (vendor?.category?.slug === 'accessories_purchase') {
      setPurchaseItems([{ itemName: '', category: '', quantity: 0, unitPrice: 0, totalPrice: 0, cylinderCodes: '' }]);
    } else {
      // Reset purchase items to trigger auto-population
      setPurchaseItems([]);
    }

    setShowPurchaseForm(true);
  };

  const handleAddPurchaseItem = () => {
    setGrandTotalInput(null);
    // Allow adding items to all vendor categories
    if (vendor?.category?.slug === 'gas_purchase') {
      setPurchaseItems((prev) => [
        ...prev,
        { itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }
      ]);
    } else {
      setPurchaseItems((prev) => [
        ...prev,
        { itemName: '', category: '', quantity: 1, unitPrice: 0, totalPrice: 0, cylinderCodes: '' }
      ]);
    }
  };

  const handleRemovePurchaseItem = (index: number) => {
    setGrandTotalInput(null);
    // Allow removing items, but keep at least one item
    setPurchaseItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  };


  const handlePurchaseItemChange = (index: number, field: string, value: any) => {
    // Reset custom grand total override when item details change
    setGrandTotalInput(null);

    // Normalize category name for case sensitivity (only for accessories purchase)
    if (field === 'category' && vendor?.category?.slug === 'accessories_purchase') {
      value = normalizeCategoryName(value);
    }

    const isGasPurchase = isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '');

    setPurchaseItems((prev) => {
      const newItems = [...prev];

      // If item doesn't exist (editing a phantom item), initialize it with defaults
      if (!newItems[index]) {
        newItems[index] = {
          itemName: '',
          quantity: 0,
          unitPrice: 0,
          totalPrice: 0,
          category: '',
          cylinderCodes: '',
          status: 'EMPTY'
        };
      }

      const updatedItem = {
        ...newItems[index],
        [field]: value
      };

      // Reset itemName when category changes
      if (field === 'category') {
        updatedItem.itemName = '';
      }

      // Auto-calculate unit price immediately when gas item is selected and base price is set
      if (isGasPurchase && field === 'itemName' && value && pricePer11_8kg > 0) {
        updatedItem.unitPrice = calculateUnitPriceFromBase(value, pricePer11_8kg);
      }

      // Auto-calculate total price with 2-decimal precision (no whole-rupee roundoff)
      if (
        field === 'quantity' ||
        field === 'unitPrice' ||
        (isGasPurchase && field === 'itemName' && value && pricePer11_8kg > 0)
      ) {
        const totalPrice = Number(updatedItem.quantity) * Number(updatedItem.unitPrice);
        updatedItem.totalPrice = Math.round(totalPrice * 100) / 100;
      }

      newItems[index] = updatedItem;
      return newItems;
    });

    // For gas purchase, refresh empty cylinders only when itemName changes (not on every quantity tick)
    if (isGasPurchase && field === 'itemName' && value) {
      fetchEmptyCylinders().then((cylinders) => {
        if (!cylinders) return;
        const maxQty = getMaxQuantityFromMap(value, cylinders);
        if (maxQty !== null && maxQty > 0) {
          setPurchaseItems((prev) => {
            const current = prev[index];
            if (!current || current.itemName !== value || Number(current.quantity) <= maxQty) {
              return prev;
            }
            const next = [...prev];
            next[index] = {
              ...current,
              quantity: maxQty,
              totalPrice: Math.round(maxQty * Number(current.unitPrice) * 100) / 100
            };
            return next;
          });
        }
      });
    }
  };

  // Helper function to extract cylinder type enum from item name
  // Uses the same logic as backend (generateCylinderTypeFromCapacity) for consistency
  // Dynamically matches any weight pattern (6kg, 11.8kg, 15kg, 30kg, 45.4kg, etc.)
  const getCylinderTypeFromItemName = (itemName: string): string | null => {
    if (!itemName) return null;

    const name = itemName.toLowerCase();

    // Extract weight/capacity from item name (handles patterns like "6kg", "11.8kg", "15kg", "30kg", "45.4kg", etc.)
    // Also handles formats like "Commercial (45.4kg) Gas", "commercial 45.4kg", etc.
    const weightMatch = name.match(/(\d+\.?\d*)\s*kg/i);

    if (weightMatch) {
      const capacity = parseFloat(weightMatch[1]);

      // Validate capacity
      if (isNaN(capacity) || capacity <= 0) {
        console.log(`⚠️ Invalid capacity extracted from item name: ${itemName} (capacity: ${capacity})`);
        return null;
      }

      // Prefer legacy enums for common capacities so we match existing inventory.
      if (Math.abs(capacity - 11.8) < 0.11 || name.includes('domestic')) {
        return 'DOMESTIC_11_8KG';
      }
      if (Math.abs(capacity - 15) < 0.11 || name.includes('standard')) {
        return 'STANDARD_15KG';
      }
      if (Math.abs(capacity - 45.4) < 0.11 || name.includes('commercial')) {
        return 'COMMERCIAL_45_4KG';
      }

      // Otherwise generate dynamic type from capacity (custom sizes).
      const generatedType = generateCylinderTypeFromCapacity(capacity);
      console.log(`🔍 Extracted capacity: ${capacity}kg from "${itemName}" -> Type: "${generatedType}"`);
      return generatedType;
    }

    // Fallback to keyword matching if no weight found
    if (name.includes('domestic') || name.includes('11.8')) {
      return 'DOMESTIC_11_8KG';
    } else if (name.includes('commercial') || name.includes('45.4')) {
      return 'COMMERCIAL_45_4KG';
    } else if (name.includes('standard') || name.includes('15kg') || name.includes('15 kg')) {
      return 'STANDARD_15KG';
    } else if (name.includes('6kg') || name.includes('6 kg')) {
      return 'CYLINDER_6KG';
    } else if (name.includes('30kg') || name.includes('30 kg')) {
      return 'CYLINDER_30KG';
    }

    console.log(`⚠️ Could not extract cylinder type from item name: ${itemName}`);
    return null;
  };

  const getCylinderVariantKeyFromItemName = (
    itemName: string,
    cylindersMap: typeof emptyCylinders = emptyCylinders
  ): string | null => {
    if (!itemName || !itemName.trim()) return null;
    // Extract typeName (e.g. "Plastic") from the label.
    // Supports:
    // - "Plastic 15kg"
    // - "Plastic (15kg)"
    // - "Standard (15kg) Cylinder"
    // - "Commercial (45.4kg) Gas"
    const m = itemName.match(/^\s*([^\d(]+?)\s*(?:\(|\b)\s*(\d+(?:\.\d+)?)\s*kg/i);
    const rawTypeName = m?.[1]?.trim() || '';
    const capacity = getCapacityFromItemName(itemName) || null;
    const typeName =
      rawTypeName && !/cylinder|gas/i.test(rawTypeName) ? rawTypeName : null;

    // IMPORTANT:
    // `/api/inventory/empty-cylinders` keys include the *actual* cylinderType from DB.
    // Custom 15kg variants may use CYLINDER_15KG (not STANDARD_15KG), so we first
    // resolve the key by matching (capacity + typeName) against the fetched keys.
    const desiredTypeNameLower = typeName ? typeName.trim().toLowerCase() : null;
    if (capacity && Object.keys(cylindersMap).length > 0) {
      const matchKey = Object.keys(cylindersMap).find((k) => {
        const parsed = parseCylinderVariantKey(k);
        if (!parsed) return false;
        if (parsed.capacity === null || parsed.capacity === undefined) return false;
        if (Math.abs(parsed.capacity - capacity) > 0.11) return false;
        const tn = parsed.normalizedTypeNameLower ?? null;
        return (tn ?? null) === (desiredTypeNameLower ?? null);
      });
      if (matchKey) return matchKey;
    }

    // Fallback: build a key using a generated cylinderType.
    const cylinderType = getCylinderTypeFromItemName(itemName) || generateCylinderTypeFromCapacity(capacity || 0);
    if (!cylinderType) return null;
    return buildCylinderVariantKey({ cylinderType, typeName, capacity });
  };

  const getMaxQuantityFromMap = (
    itemName: string,
    cylindersMap: typeof emptyCylinders
  ): number | null => {
    if (!isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
      return null;
    }

    if (!itemName || !itemName.trim()) {
      return null;
    }

    const variantKey = getCylinderVariantKeyFromItemName(itemName, cylindersMap);
    if (!variantKey) {
      return null;
    }

    // Dynamically get count for any cylinder variant
    let cylinders = cylindersMap[variantKey];

    // If not found, try case-insensitive match
    if (!cylinders && Object.keys(cylindersMap).length > 0) {
      const matchingKey = Object.keys(cylindersMap).find(
        key => key.toUpperCase() === variantKey.toUpperCase()
      );
      if (matchingKey) {
        cylinders = cylindersMap[matchingKey];
      }
    }

    return cylinders ? cylinders.length : 0;
  };

  const getMaxQuantity = (itemName: string) => getMaxQuantityFromMap(itemName, emptyCylinders);


  const handleCylinderSelection = (cylinderType: string, cylinderId: string, isSelected: boolean) => {
    setSelectedCylinders(prev => {
      const currentSelection = prev[cylinderType as keyof typeof prev];
      if (isSelected) {
        return {
          ...prev,
          [cylinderType]: [...currentSelection, cylinderId]
        };
      } else {
        return {
          ...prev,
          [cylinderType]: currentSelection.filter(id => id !== cylinderId)
        };
      }
    });
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();

    if (isSubmittingPurchaseRef.current || submittingPurchase) {
      return;
    }
    isSubmittingPurchaseRef.current = true;
    setSubmittingPurchase(true);

    try {
      // For gas purchase, validate quantity doesn't exceed available cylinders
      if (isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
        for (const item of purchaseItems) {
          if (item.itemName.trim() && item.quantity > 0) {
            const maxQty = getMaxQuantity(item.itemName);
            if (maxQty !== null && maxQty !== undefined && item.quantity > maxQty) {
              alert(`Quantity for "${item.itemName}" exceeds available empty cylinders. Maximum available: ${maxQty}`);
              return;
            }

            // Check if cylinder type exists in inventory
            const variantKey = getCylinderVariantKeyFromItemName(item.itemName);
            if (variantKey && (!emptyCylinders[variantKey] || emptyCylinders[variantKey].length === 0)) {
              alert(`No empty cylinders available for "${item.itemName}". Please ensure cylinders of this type exist in inventory.`);
              return;
            }
          }
        }
      }

      // Filter items that have quantity > 0
      const validItems = purchaseItems.filter(item =>
        item.itemName.trim() && item.quantity > 0 && item.unitPrice > 0
      );

      if (validItems.length === 0) {
        alert('Please add at least one item with quantity and price');
        return;
      }

      if (effectiveGrandTotal <= 0) {
        alert('Please enter a valid grand total greater than 0');
        return;
      }

      // If grand total was adjusted, adjust items proportionally so that sum(items.totalPrice) === effectiveGrandTotal
      let itemsToSubmit = [...validItems];
      const baseTotal = calculatePurchaseTotal();
      if (Math.abs(effectiveGrandTotal - baseTotal) > 0.001 && itemsToSubmit.length > 0) {
        if (itemsToSubmit.length === 1) {
          const item = itemsToSubmit[0];
          const newTotalPrice = effectiveGrandTotal;
          const newUnitPrice = item.quantity > 0
            ? Math.round((newTotalPrice / item.quantity) * 100) / 100
            : item.unitPrice;
          itemsToSubmit = [{
            ...item,
            totalPrice: newTotalPrice,
            unitPrice: newUnitPrice
          }];
        } else if (baseTotal > 0) {
          const ratio = effectiveGrandTotal / baseTotal;
          let runningTotal = 0;
          itemsToSubmit = itemsToSubmit.map((item, idx) => {
            if (idx === itemsToSubmit.length - 1) {
              const lastItemTotal = Math.round((effectiveGrandTotal - runningTotal) * 100) / 100;
              const lastUnitPrice = item.quantity > 0
                ? Math.round((lastItemTotal / item.quantity) * 100) / 100
                : item.unitPrice;
              return {
                ...item,
                totalPrice: lastItemTotal,
                unitPrice: lastUnitPrice
              };
            }
            const itemTotal = Math.round(Number(item.totalPrice) * ratio * 100) / 100;
            runningTotal += itemTotal;
            const unitPrice = item.quantity > 0
              ? Math.round((itemTotal / item.quantity) * 100) / 100
              : item.unitPrice;
            return {
              ...item,
              totalPrice: itemTotal,
              unitPrice: unitPrice
            };
          });
        }
      }

      console.log('Submitting purchase with invoice number:', purchaseFormData.invoiceNumber);
      const purchaseDateTime = combineLocalDateAndTime(
        purchaseFormData.date,
        purchaseFormData.time
      ).toISOString();
      console.log('Purchase data:', {
        items: itemsToSubmit,
        invoiceNumber: purchaseFormData.invoiceNumber,
        notes: purchaseFormData.notes,
        purchaseDate: purchaseDateTime,
        paidAmount: purchaseFormData.paidAmount,
        totalAmount: effectiveGrandTotal
      });

      const response = await fetch(`/api/vendors/${vendorId}/purchases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: itemsToSubmit,
          invoiceNumber: purchaseFormData.invoiceNumber,
          notes: purchaseFormData.notes,
          purchaseDate: purchaseDateTime,
          paidAmount: purchaseFormData.paidAmount,
          paymentMethod: purchaseFormData.paymentMethod,
          totalAmount: effectiveGrandTotal,
          ...(isGasPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '') &&
            pricePer11_8kg > 0
            ? { pricePer11_8kg }
            : {}),
        })
      });

      if (!response.ok) {
        const error = await response.json();
        console.error('Purchase creation failed:', error);
        alert(error.error || 'Failed to create purchase');
        return;
      }

      const result = await response.json();
      console.log('Purchase created successfully:', result);

      // Reset form
      setShowPurchaseForm(false);
      setGrandTotalInput(null);

      // Reset to initial state based on category
      if (vendor?.category?.slug === 'gas_purchase') {
        // Start with one empty item for gas purchase
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }]);
        // Reset price per 11.8kg
        setPricePer11_8kg(0);
      } else if (vendor?.category?.slug === 'accessories_purchase') {
        // Start with one empty item for accessories
        setPurchaseItems([{ itemName: '', category: '', quantity: 0, unitPrice: 0, totalPrice: 0, cylinderCodes: '' }]);
      } else if (isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
        // Start with one empty item for cylinder purchase (matching gas purchase behavior)
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '', status: 'EMPTY' }]);
      } else if (vendor?.category?.slug === 'vaporizer_purchase') {
        // Start with one empty item row (matching cylinder purchase behavior)
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
      } else {
        // Generic form (valves, etc.) - start with one empty item row
        setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
      }

      setPurchaseFormData({
        invoiceNumber: '',
        notes: '',
        date: todayLocalDate(),
        time: nowLocalTime(),
        paidAmount: 0,
        paymentMethod: 'CASH'
      });
      fetchVendor();
    } catch (error) {
      console.error('Error creating purchase:', error);
      alert('Failed to create purchase');
    } finally {
      isSubmittingPurchaseRef.current = false;
      setSubmittingPurchase(false);
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = itemFormData.name.trim();
    const trimmedCategory = itemFormData.category.trim();

    if (!trimmedName) {
      setItemFormError('Item name is required.');
      return;
    }
    if (itemGuidance.requireCategory && !trimmedCategory) {
      setItemFormError('Both item name and category are required for this vendor category.');
      return;
    }

    setItemFormError(null);
    try {
      const response = await fetch(`/api/vendors/${vendorId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...itemFormData,
          name: trimmedName,
          category: trimmedCategory,
        })
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        setItemFormError(error.error || 'Failed to add item');
        return;
      }

      setShowItemForm(false);
      setItemFormData({ name: '', description: '', category: '' });
      setItemFormError(null);
      fetchVendor();
      fetchVendorItems();
    } catch (error) {
      console.error('Error adding item:', error);
      setItemFormError('Failed to add item');
    }
  };

  const formatCurrency = (amount: number) => {
    const num = Number(amount || 0);
    return new Intl.NumberFormat('en-PK', {
      style: 'currency',
      currency: 'PKR',
      minimumFractionDigits: Math.abs(num) % 1 !== 0 ? 2 : 0,
      maximumFractionDigits: 2
    }).format(num);
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-PK', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  const formatDateTime = (dateString: string) => {
    return new Date(dateString).toLocaleString('en-PK', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  };

  if (loading) {
    return (
      <div className="p-6">
        <VendorDetailSkeleton />
      </div>
    );
  }

  if (!vendor) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="py-12 text-center">
            <h3 className="text-lg font-medium text-gray-900 mb-2">
              Vendor not found
            </h3>
            <Link href="/vendors" aria-label="Back">
              <Button variant="outline" size="sm" className="flex items-center justify-center h-9 w-9 p-0 shrink-0">
                <ArrowLeftIcon className="w-4 h-4" />
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6">
        <Link href={`/vendors/category/${vendor.category.id}`} aria-label="Back" className="inline-flex mb-4">
          <Button variant="outline" size="sm" className="flex items-center justify-center h-9 w-9 p-0 shrink-0">
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
        </Link>

        <div className="flex justify-between items-start">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 mb-2">
              {vendor.name || vendor.companyName || 'Unnamed Vendor'}
            </h1>
            <p className="text-gray-600">{vendor.vendorCode}</p>
          </div>
          <div className="flex gap-2">
            <div className="relative">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowMoreMenu(!showMoreMenu)}
                className="text-xs h-9 w-9 p-0 flex items-center justify-center text-gray-600 hover:text-gray-900 border-gray-300 hover:bg-gray-50"
                title="More Options"
              >
                <EllipsisVerticalIcon className="w-5 h-5" />
              </Button>

              {showMoreMenu && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setShowMoreMenu(false)}
                  />
                  <div className="absolute right-0 top-full mt-1 w-52 bg-white rounded-lg shadow-xl border border-gray-100 py-1.5 z-30 animate-in fade-in zoom-in-95 duration-100">
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        setEditFormData({
                          name: vendor.name || vendor.companyName || '',
                          contactPerson: vendor.contactPerson || '',
                          phone: vendor.phone || '',
                          email: vendor.email || '',
                          address: vendor.address || ''
                        });
                        setShowEditModal(true);
                      }}
                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-gray-700 hover:bg-blue-50 hover:text-blue-600 flex items-center gap-2 transition-colors"
                    >
                      <PencilIcon className="w-4 h-4 text-blue-500" />
                      Edit Vendor
                    </button>

                    {session?.user?.role === 'SUPER_ADMIN' && (
                      <>
                        <div className="my-1 border-t border-gray-100" />
                        <div className="px-3.5 py-1">
                          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Advanced Actions</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setClearRecordsReason('');
                            setConfirmVendorNameInput('');
                            setClearRecordsError(null);
                            setShowClearRecordsModal(true);
                          }}
                          className="w-full text-left px-3.5 py-2 text-xs font-medium text-amber-600 hover:bg-amber-50 flex items-center gap-2 transition-colors"
                        >
                          <TrashIcon className="w-4 h-4 text-amber-500" />
                          Clear All Records...
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setDeleteConfirmationName('');
                            setShowDeleteConfirm(true);
                          }}
                          className="w-full text-left px-3.5 py-2 text-xs font-medium text-red-600 hover:bg-red-50 flex items-center gap-2 transition-colors"
                        >
                          <TrashIcon className="w-4 h-4 text-red-500" />
                          Delete Vendor...
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Contact Info */}
      {(vendor.contactPerson || vendor.phone || vendor.email || vendor.address) && (
        <Card className="mb-4 shadow-sm border-gray-200">
          <CardContent className="p-2.5">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              {vendor.contactPerson && (
                <div className="flex items-center">
                  <span className="text-gray-500 mr-2">Contact:</span>
                  <span className="font-semibold text-gray-900 truncate">{vendor.contactPerson}</span>
                </div>
              )}
              {vendor.phone && (
                <div className="flex items-center">
                  <span className="text-gray-500 mr-2">Phone:</span>
                  <span className="font-semibold text-gray-900 truncate">{vendor.phone}</span>
                </div>
              )}
              {vendor.email && (
                <div className="flex items-center">
                  <span className="text-gray-500 mr-2">Email:</span>
                  <span className="font-semibold text-gray-900 truncate">{vendor.email}</span>
                </div>
              )}
              {vendor.address && (
                <div className="flex items-center">
                  <span className="text-gray-500 mr-2">Address:</span>
                  <span className="font-semibold text-gray-900 truncate max-w-xs">{vendor.address}</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Financial Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-6">
        <Card className="shadow-sm border-gray-200">
          <CardContent className="p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium mb-0.5 uppercase tracking-wide">Cash Out (Purchases)</p>
                <p className="text-lg font-bold text-red-600">
                  {formatCurrency(vendor.financialSummary.cashOut)}
                </p>
              </div>
              <div className="p-2 bg-red-50 rounded-md">
                <ShoppingCartIcon className="w-5 h-5 text-red-600" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border-gray-200">
          <CardContent className="p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium mb-0.5 uppercase tracking-wide">Cash In (Payments)</p>
                <p className="text-lg font-bold text-green-600">
                  {formatCurrency(vendor.financialSummary.cashIn)}
                </p>
                {(vendor.financialSummary.totalDiscounts || 0) > 0 && (
                  <p className="text-[11px] font-medium text-emerald-700 mt-0.5">
                    + {formatCurrency(vendor.financialSummary.totalDiscounts || 0)} discount
                  </p>
                )}
              </div>
              <div className="p-2 bg-green-50 rounded-md">
                <BanknotesIcon className="w-5 h-5 text-green-600" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-sm border-gray-200">
          <CardContent className="p-3">
            <div className="flex items-center justify-between">
              <div className="flex-1 min-w-0 mr-2">
                <p className="text-xs text-gray-500 font-medium mb-0.5 uppercase tracking-wide">Net Balance</p>
                <div className="flex items-baseline flex-wrap gap-2">
                  <p className={`text-lg font-bold truncate ${vendor.financialSummary.netBalance < 0 ? 'text-red-600' : 'text-green-600'}`}>
                    {formatCurrency(vendor.financialSummary.netBalance)}
                  </p>
                  {(vendor.financialSummary.netBalance !== 0) && (
                    <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${vendor.financialSummary.netBalance < 0 ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-600'}`}>
                      {vendor.financialSummary.netBalance < 0 ? 'You Owe' : 'Owes You'}
                    </span>
                  )}
                </div>
                {isGasPurchaseCategory(vendor.category?.slug || '', vendor.category?.name || '') &&
                  getVendorOwedRupees() > 0 && (
                    <div className="mt-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setBalanceDiscountError(null);
                          setBalanceDiscountAmount('');
                          setBalanceDiscountReason('');
                          setBalanceDiscountDate(todayLocalDate());
                          setBalanceDiscountTime(nowLocalTime());
                          setShowBalanceDiscountModal(true);
                        }}
                        className="h-7 text-[11px] px-2.5 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                      >
                        <TagIcon className="w-3.5 h-3.5 mr-1" />
                        Add Discount
                      </Button>
                    </div>
                  )}
              </div>
              <div className={`p-2 rounded-md ${vendor.financialSummary.netBalance < 0 ? 'bg-red-50' : vendor.financialSummary.netBalance > 0 ? 'bg-green-50' : 'bg-gray-50'}`}>
                <CurrencyDollarIcon className={`w-5 h-5 ${vendor.financialSummary.netBalance < 0 ? 'text-red-600' : vendor.financialSummary.netBalance > 0 ? 'text-green-600' : 'text-gray-500'}`} />
              </div>
            </div>
          </CardContent>
        </Card>

        {vendor.creditBalance !== undefined && vendor.creditBalance !== 0 && (
          <Card className="shadow-sm border-gray-200 md:col-span-3">
            <CardContent className="p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500 font-medium mb-0.5 uppercase tracking-wide">Credit Balance</p>
                  <div className="flex items-center gap-2">
                    <p className={`text-lg font-bold ${vendor.creditBalance > 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {vendor.creditBalance > 0 ? '+' : ''}{formatCurrency(Math.abs(vendor.creditBalance))}
                    </p>
                    <span className="text-[10px] text-gray-500">
                      {vendor.creditBalance > 0 ? '(Vendor owes you)' : '(You owe vendor)'}
                    </span>
                  </div>
                </div>
                <div className={`p-2 rounded-md ${vendor.creditBalance > 0 ? 'bg-green-50' : 'bg-red-50'}`}>
                  <CurrencyDollarIcon className={`w-5 h-5 ${vendor.creditBalance > 0 ? 'text-green-600' : 'text-red-600'}`} />
                </div>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Tabs */}
      <div className="mb-6">
        <div className="border-b border-gray-200">
          <nav className="-mb-px flex space-x-8">
            <button
              onClick={() => setActiveTab('purchases')}
              className={`py-4 px-1 border-b-2 font-medium text-sm ${activeTab === 'purchases'
                ? 'border-blue-500 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
            >
              Entries
            </button>
            <button
              onClick={() => setActiveTab('items')}
              className={`py-4 px-1 border-b-2 font-medium text-sm ${activeTab === 'items'
                ? 'border-blue-500 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
            >
              Items ({vendor.inventories?.length || 0})
            </button>
            <button
              onClick={() => setActiveTab('financial')}
              className={`py-4 px-1 border-b-2 font-medium text-sm ${activeTab === 'financial'
                ? 'border-blue-500 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
            >
              Financial Report
            </button>
          </nav>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'purchases' && (
        <div>
          <div className="mb-6 flex justify-between items-center">
            <h2 className="text-xl font-semibold text-gray-900">
              Entries (Total {getFilteredPurchaseEntries().length})
            </h2>
            <div className="flex items-center gap-4">
              <div className="w-40">
                <CustomSelect
                  value={purchaseFilter}
                  onChange={(val) => setPurchaseFilter(val)}
                  options={[
                    { label: 'All Time', value: 'all' },
                    { label: 'Today', value: 'today' },
                    { label: 'This Week', value: 'week' },
                    { label: 'Two Weeks', value: 'twoWeeks' },
                    { label: 'This Month', value: 'month' },
                    { label: 'Two Months', value: 'twoMonths' },
                    { label: 'Six Months', value: 'sixMonths' },
                    { label: 'This Year', value: 'year' },
                  ]}
                  className="h-9"
                />
              </div>
              <Button
                size="sm"
                disabled={submittingPurchase}
                onClick={showPurchaseForm ? () => {
                  setShowPurchaseForm(false);
                  // Reset price per 11.8kg when canceling
                  if (vendor?.category?.slug === 'gas_purchase') {
                    setPricePer11_8kg(0);
                  }
                  setGrandTotalInput(null);
                } : handleOpenPurchaseForm}
                className="flex items-center gap-2 h-9 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <PlusIcon className="w-4 h-4" />
                {showPurchaseForm ? 'Cancel' : 'Add Purchase Entry'}
              </Button>
            </div>
          </div>

          {/* Purchase Form */}
          {showPurchaseForm && (
            <Card className="mb-6">
              <CardHeader>
                <CardTitle>Add New Purchase Entry</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSubmitPurchase} className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Invoice Number
                      </label>
                      <Input
                        value={purchaseFormData.invoiceNumber}
                        readOnly
                        className="bg-gray-50 text-gray-900 cursor-not-allowed h-9 text-sm"
                        placeholder="Auto-generated"
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        Invoice number is automatically generated
                      </p>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Notes
                      </label>
                      <Input
                        value={purchaseFormData.notes}
                        onChange={(e) => setPurchaseFormData({
                          ...purchaseFormData,
                          notes: e.target.value
                        })}
                        placeholder="Physical bill no. / additional notes"
                        className="h-9 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Date
                      </label>
                      <Input
                        type="date"
                        value={purchaseFormData.date}
                        onChange={(e) => setPurchaseFormData({
                          ...purchaseFormData,
                          date: e.target.value
                        })}
                        required
                        className="h-9 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Time
                      </label>
                      <Input
                        type="time"
                        value={purchaseFormData.time}
                        onChange={(e) => setPurchaseFormData({
                          ...purchaseFormData,
                          time: e.target.value
                        })}
                        required
                        className="h-9 text-sm"
                      />
                    </div>
                  </div>

                  {/* Price Per 11.8kg - Only for gas purchase */}
                  {vendor?.category?.slug === 'gas_purchase' && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Price Per 11.8kg
                      </label>
                      <Input
                        type="number"
                        value={pricePer11_8kg === 0 ? '' : pricePer11_8kg}
                        onChange={(e) => {
                          const value = parseFloat(e.target.value) || 0;
                          setPricePer11_8kg(value);
                          // Auto-update unit prices for all items
                          updateUnitPricesFromBase(value);
                        }}
                        placeholder="Enter price per 11.8kg"
                        min="0"
                        step="0.5"
                        className="max-w-xs h-9 text-sm"
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        Unit prices for all cylinder types will be calculated based on this base price
                      </p>
                    </div>
                  )}

                  <div>
                    {vendor?.category?.slug === 'accessories_purchase' ? (
                      // Professional accessories purchase form
                      <div>
                        <div className="flex justify-between items-center mb-4">
                          <label className="text-lg font-semibold text-gray-900">
                            {vendor.category.name}
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddPurchaseItem}
                            className="h-9 text-sm"
                          >
                            <PlusIcon className="w-4 h-4 mr-1" />
                            Add Item
                          </Button>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[900px] border-collapse border border-gray-300" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              <col style={{ width: '23%' }} />
                              <col style={{ width: '23%' }} />
                              <col style={{ width: '13%' }} />
                              <col style={{ width: '13%' }} />
                              <col style={{ width: '13%' }} />
                              <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-gray-50">
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Category
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Item Type
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Quantity
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price Per Unit
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price Per Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Actions
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {getDisplayItems().map((item, index) => (
                                <tr key={index}>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <CustomSelect
                                      value={item.category || ''}
                                      onChange={(val) => handlePurchaseItemChange(index, 'category', val)}
                                      options={[
                                        ...[...new Set(vendorItems.map(item => normalizeCategoryName(item.category)))].map((category) => ({
                                          value: category,
                                          label: category
                                        }))
                                      ]}
                                      placeholder="Select Category"
                                      className="h-9"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <CustomSelect
                                      value={item.itemName}
                                      onChange={(val) => handlePurchaseItemChange(index, 'itemName', val)}
                                      options={vendorItems
                                        .filter(vi => normalizeCategoryName(vi.category) === item.category)
                                        .map((vendorItem) => ({
                                          value: vendorItem.name,
                                          label: vendorItem.name
                                        }))}
                                      placeholder="Select Item Type"
                                      className="h-9"
                                      disabled={!item.category}
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.quantity === 0 ? '' : item.quantity}
                                      onChange={(e) => handlePurchaseItemChange(index, 'quantity', e.target.value)}
                                      placeholder="0"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.unitPrice === 0 ? '' : item.unitPrice}
                                      onChange={(e) => handlePurchaseItemChange(index, 'unitPrice', e.target.value)}
                                      placeholder="0"
                                      min="0"
                                      step="0.01"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center font-medium text-gray-900 text-sm">
                                    Rs {item.totalPrice || 0}
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleRemovePurchaseItem(index)}
                                      disabled={getDisplayItems().length <= 1}
                                      className="text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed h-8 text-sm px-2"
                                    >
                                      Remove
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr className="bg-gray-50">
                                <td colSpan={3} className="border border-gray-300 px-2 py-2 text-right font-semibold text-gray-700 text-sm">
                                  Grand Total:
                                </td>
                                <td className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-900 text-sm">
                                  Rs {purchaseItems.reduce((sum, item) => sum + (item.totalPrice || 0), 0)}
                                </td>
                                <td className="border border-gray-300 px-2 py-2"></td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    ) : vendor?.category?.slug === 'gas_purchase' ? (
                      // Gas purchase form with dropdown for vendor items
                      <div>
                        <div className="flex justify-between items-center mb-4">
                          <label className="text-lg font-semibold text-gray-900">
                            {vendor.category.name}
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddPurchaseItem}
                            className="h-9 text-sm"
                          >
                            <PlusIcon className="w-4 h-4 mr-1" />
                            Add Item
                          </Button>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[900px] border-collapse border border-gray-300" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              <col style={{ width: '30%' }} />
                              <col style={{ width: '15%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-gray-50">
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Quantity
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Unit
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Actions
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {getDisplayItems().map((item, index) => {
                                const maxQty = getMaxQuantity(item.itemName);
                                return (
                                  <tr key={index}>
                                    <td className="border border-gray-300 px-2 py-2">
                                      <CustomSelect
                                        value={item.itemName}
                                        onChange={(val) => handlePurchaseItemChange(index, 'itemName', val)}
                                        options={vendorItems.map((vendorItem) => ({
                                          value: vendorItem.name,
                                          label: vendorItem.name
                                        }))}
                                        placeholder="Select Item"
                                        className="h-9"
                                      />
                                    </td>
                                    <td className="border border-gray-300 px-2 py-1">
                                      <div className="space-y-1">
                                        <Input
                                          type="number"
                                          value={item.quantity === 0 ? '' : item.quantity}
                                          onChange={(e) => {
                                            const parsedValue = e.target.value === '' ? 0 : parseInt(e.target.value) || 0;
                                            let inputValue: number = parsedValue;

                                            // Enforce max quantity if available (prevent exceeding max)
                                            if (maxQty !== null && maxQty !== undefined && maxQty > 0 && inputValue > maxQty) {
                                              inputValue = maxQty;
                                            }

                                            // Don't allow negative values
                                            if (inputValue < 0) {
                                              inputValue = 0;
                                            }

                                            handlePurchaseItemChange(index, 'quantity', inputValue);
                                          }}
                                          onBlur={(e) => {
                                            const currentValue = parseInt(e.target.value) || 0;

                                            // Clamp to max on blur if exceeded
                                            if (maxQty !== null && maxQty !== undefined && maxQty > 0 && currentValue > maxQty) {
                                              handlePurchaseItemChange(index, 'quantity', maxQty);
                                            }
                                          }}
                                          placeholder="Enter quantity"
                                          min="0"
                                          step="1"
                                          max={maxQty || undefined}
                                          className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                        />
                                        {maxQty !== null && maxQty !== undefined && maxQty > 0 && (
                                          <p className="text-[10px] text-gray-500 text-center">
                                            Max: {maxQty} available
                                          </p>
                                        )}
                                        {maxQty === 0 && item.itemName && (
                                          <p className="text-[10px] text-red-500 text-center">
                                            No empty cylinders available
                                          </p>
                                        )}
                                      </div>
                                    </td>
                                    <td className="border border-gray-300 px-2 py-1">
                                      <Input
                                        type="number"
                                        value={item.unitPrice === 0 ? '' : item.unitPrice}
                                        onChange={(e) => {
                                          handlePurchaseItemChange(index, 'unitPrice', e.target.value);
                                        }}
                                        placeholder="Enter price per unit"
                                        min="0"
                                        step="0.01"
                                        className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none [-moz-appearance:textfield]"
                                      />
                                      {pricePer11_8kg > 0 && item.itemName && (
                                        <p className="text-[10px] text-gray-400 text-center mt-0.5">
                                          Auto-calculated
                                        </p>
                                      )}
                                    </td>

                                    <td className="border border-gray-300 px-2 py-2 text-center font-medium text-sm">
                                      {formatCurrency(item.totalPrice)}
                                    </td>
                                    <td className="border border-gray-300 px-2 py-2 text-center">
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => handleRemovePurchaseItem(index)}
                                        disabled={getDisplayItems().length <= 1}
                                        className="text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed h-8 text-sm px-2"
                                      >
                                        Remove
                                      </Button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                            <tfoot>
                              <tr className="bg-gray-50">
                                <td colSpan={3} className="border border-gray-300 px-2 py-2 text-right font-semibold text-gray-700 text-sm">
                                  Grand Total:
                                </td>
                                <td className="border border-gray-300 px-2 py-1 text-center font-semibold text-gray-900 text-sm">
                                  <div className="flex items-center justify-center gap-1">
                                    <span className="text-xs font-semibold text-gray-600">Rs</span>
                                    <Input
                                      type="number"
                                      value={grandTotalInput !== null ? grandTotalInput : (effectiveGrandTotal === 0 ? '' : effectiveGrandTotal)}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        if (val === '') {
                                          setGrandTotalInput(null);
                                        } else {
                                          const parsed = parseFloat(val);
                                          setGrandTotalInput(parsed < 0 ? '0' : val);
                                        }
                                      }}
                                      placeholder="0"
                                      min="0"
                                      step="0.01"
                                      className="text-center font-semibold text-gray-900 border-0 focus:ring-1 bg-white/80 h-8 text-sm w-32 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none [-moz-appearance:textfield]"
                                    />
                                  </div>
                                  {grandTotalInput !== null && Math.abs(parseFloat(grandTotalInput || '0') - calculatePurchaseTotal()) > 0.001 && (
                                    <div className="text-[10px] text-gray-500 mt-0.5 text-center">
                                      <span>Auto: Rs {calculatePurchaseTotal().toLocaleString('en-PK', { minimumFractionDigits: (calculatePurchaseTotal() % 1 !== 0) ? 2 : 0, maximumFractionDigits: 2 })}</span>
                                      {' · '}
                                      <button
                                        type="button"
                                        onClick={() => setGrandTotalInput(null)}
                                        className="text-blue-600 hover:underline font-medium"
                                      >
                                        Reset
                                      </button>
                                    </div>
                                  )}
                                </td>
                                <td className="border border-gray-300 px-2 py-2"></td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    ) : isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '') ? (
                      // Cylinder purchase form with dropdown for vendor items (matching gas purchase UI)
                      <div>
                        <div className="flex justify-between items-center mb-4">
                          <label className="text-lg font-semibold text-gray-900">
                            {vendor.category.name}
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddPurchaseItem}
                            className="h-9 text-sm"
                          >
                            <PlusIcon className="w-4 h-4 mr-1" />
                            Add Item
                          </Button>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[900px] border-collapse border border-gray-300" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              <col style={{ width: '30%' }} />
                              <col style={{ width: '15%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-gray-50">
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Quantity
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Unit
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Actions
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {getDisplayItems().map((item, index) => (
                                <tr key={index}>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <CustomSelect
                                      value={item.itemName}
                                      onChange={(val) => handlePurchaseItemChange(index, 'itemName', val)}
                                      options={vendorItems.length > 0 ? (
                                        vendorItems.map((vendorItem) => ({
                                          value: vendorItem.name,
                                          label: vendorItem.name
                                        }))
                                      ) : (
                                        defaultCylinderItems.map((defaultItem) => ({
                                          value: defaultItem.itemName,
                                          label: defaultItem.itemName
                                        }))
                                      )}
                                      placeholder="Select Item"
                                      className="h-9"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <div className="space-y-1">
                                      <Input
                                        type="number"
                                        value={item.quantity === 0 ? '' : item.quantity}
                                        onChange={(e) => handlePurchaseItemChange(
                                          index,
                                          'quantity',
                                          e.target.value
                                        )}
                                        placeholder="Enter quantity"
                                        min="0"
                                        step="1"
                                        max={getMaxQuantity(item.itemName) || undefined}
                                        className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                      />
                                      {(() => {
                                        const maxQty = getMaxQuantity(item.itemName);
                                        return maxQty !== null && maxQty !== undefined && maxQty > 0 && (
                                          <p className="text-[10px] text-gray-500 text-center">
                                            Max: {maxQty} available
                                          </p>
                                        );
                                      })()}
                                      {(() => {
                                        const maxQty = getMaxQuantity(item.itemName);
                                        return maxQty === 0 && item.itemName && (
                                          <p className="text-[10px] text-red-500 text-center">
                                            No items available
                                          </p>
                                        );
                                      })()}
                                    </div>
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.unitPrice === 0 ? '' : item.unitPrice}
                                      onChange={(e) => handlePurchaseItemChange(
                                        index,
                                        'unitPrice',
                                        e.target.value
                                      )}
                                      placeholder="Enter price per unit"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center font-medium text-sm">
                                    {formatCurrency(item.totalPrice)}
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleRemovePurchaseItem(index)}
                                      disabled={getDisplayItems().length <= 1}
                                      className="text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed h-8 text-sm px-2"
                                    >
                                      Remove
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr className="bg-gray-50">
                                <td colSpan={3} className="border border-gray-300 px-2 py-2 text-right font-semibold text-gray-700 text-sm">
                                  Grand Total:
                                </td>
                                <td className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-900 text-sm">
                                  {formatCurrency(calculatePurchaseTotal())}
                                </td>
                                <td className="border border-gray-300 px-2 py-2"></td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    ) : vendor?.category?.slug === 'vaporizer_purchase' ? (
                      // Vaporizer purchase form with dropdown for vendor items (matching cylinder purchase UI)
                      <div>
                        <div className="flex justify-between items-center mb-4">
                          <label className="text-lg font-semibold text-gray-900">
                            {vendor.category.name}
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddPurchaseItem}
                            className="h-9 text-sm"
                          >
                            <PlusIcon className="w-4 h-4 mr-1" />
                            Add Item
                          </Button>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[900px] border-collapse border border-gray-300" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              <col style={{ width: '30%' }} />
                              <col style={{ width: '15%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-gray-50">
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Quantity
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Unit
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Actions
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {getDisplayItems().map((item, index) => (
                                <tr key={index}>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <CustomSelect
                                      value={item.itemName}
                                      onChange={(val) => handlePurchaseItemChange(index, 'itemName', val)}
                                      options={vendorItems.length > 0 ? (
                                        vendorItems.map((vendorItem) => ({
                                          value: vendorItem.name,
                                          label: vendorItem.name
                                        }))
                                      ) : (
                                        defaultVaporizerItems.map((defaultItem) => ({
                                          value: defaultItem.itemName,
                                          label: defaultItem.itemName
                                        }))
                                      )}
                                      placeholder="Select Item"
                                      className="h-9"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.quantity === 0 ? '' : item.quantity}
                                      onChange={(e) => handlePurchaseItemChange(
                                        index,
                                        'quantity',
                                        e.target.value
                                      )}
                                      placeholder="Enter quantity"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.unitPrice === 0 ? '' : item.unitPrice}
                                      onChange={(e) => handlePurchaseItemChange(
                                        index,
                                        'unitPrice',
                                        e.target.value
                                      )}
                                      placeholder="Enter price per unit"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center font-medium text-sm">
                                    {formatCurrency(item.totalPrice)}
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleRemovePurchaseItem(index)}
                                      disabled={getDisplayItems().length <= 1}
                                      className="text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed h-8 text-sm px-2"
                                    >
                                      Remove
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr className="bg-gray-50">
                                <td colSpan={3} className="border border-gray-300 px-2 py-2 text-right font-semibold text-gray-700 text-sm">
                                  Grand Total:
                                </td>
                                <td className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-900 text-sm">
                                  {formatCurrency(calculatePurchaseTotal())}
                                </td>
                                <td className="border border-gray-300 px-2 py-2"></td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    ) : (
                      // Generic form for other categories (valves, etc.) - matching cylinder purchase UI
                      <div>
                        <div className="flex justify-between items-center mb-4">
                          <label className="text-lg font-semibold text-gray-900">
                            {vendor?.category?.name || 'Items'}
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddPurchaseItem}
                            className="h-9 text-sm"
                          >
                            <PlusIcon className="w-4 h-4 mr-1" />
                            Add Item
                          </Button>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[900px] border-collapse border border-gray-300" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              <col style={{ width: '30%' }} />
                              <col style={{ width: '15%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '20%' }} />
                              <col style={{ width: '15%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-gray-50">
                                <th className="border border-gray-300 px-2 py-2 text-left font-semibold text-gray-700 text-sm">
                                  Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Quantity
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Unit
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Price per Item
                                </th>
                                <th className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-700 text-sm">
                                  Actions
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {getDisplayItems().map((item, index) => (
                                <tr key={index}>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <CustomSelect
                                      value={item.itemName}
                                      onChange={(val) => handlePurchaseItemChange(index, 'itemName', val)}
                                      options={vendorItems.length > 0 ? (
                                        vendorItems.map((vendorItem) => ({
                                          value: vendorItem.name,
                                          label: vendorItem.name
                                        }))
                                      ) : (
                                        [{ value: item.itemName, label: item.itemName }]
                                      )}
                                      placeholder="Select Item"
                                      className="h-9"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.quantity === 0 ? '' : item.quantity}
                                      onChange={(e) => handlePurchaseItemChange(
                                        index,
                                        'quantity',
                                        e.target.value
                                      )}
                                      placeholder="Enter quantity"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2">
                                    <Input
                                      type="number"
                                      value={item.unitPrice === 0 ? '' : item.unitPrice}
                                      onChange={(e) => handlePurchaseItemChange(
                                        index,
                                        'unitPrice',
                                        e.target.value
                                      )}
                                      placeholder="Enter price per unit"
                                      min="0"
                                      step="1"
                                      className="text-center border-0 focus:ring-1 bg-transparent h-9 text-sm"
                                    />
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center font-medium text-sm">
                                    {formatCurrency(Number(item.totalPrice) || 0)}
                                  </td>
                                  <td className="border border-gray-300 px-2 py-2 text-center">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleRemovePurchaseItem(index)}
                                      disabled={getDisplayItems().length <= 1}
                                      className="text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed h-8 text-sm px-2"
                                    >
                                      Remove
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr className="bg-gray-50">
                                <td colSpan={3} className="border border-gray-300 px-2 py-2 text-right font-semibold text-gray-700 text-sm">
                                  Grand Total:
                                </td>
                                <td className="border border-gray-300 px-2 py-2 text-center font-semibold text-gray-900 text-sm">
                                  {formatCurrency(calculatePurchaseTotal())}
                                </td>
                                <td className="border border-gray-300 px-2 py-2"></td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Paid Amount (Optional)
                      </label>
                      <Input
                        type="number"
                        value={purchaseFormData.paidAmount === 0 ? '' : purchaseFormData.paidAmount}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          setPurchaseFormData({
                            ...purchaseFormData,
                            paidAmount: isNaN(val) ? 0 : val
                          });
                        }}
                        placeholder="Amount paid now"
                        min="0"
                        step="1"
                        className="h-9 text-sm"
                      />
                      <p className="text-sm text-gray-500 mt-1">
                        Leave as 0 if payment will be made later
                      </p>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Payment Method <span className="text-red-500">*</span>
                      </label>
                      <CustomSelect
                        value={purchaseFormData.paymentMethod}
                        onChange={(val) => setPurchaseFormData({
                          ...purchaseFormData,
                          paymentMethod: val
                        })}
                        options={paymentMethodOptions}
                        className="h-9"
                        required
                      />
                    </div>
                  </div>

                  <div className="flex gap-3">
                    <Button
                      type="submit"
                      disabled={submittingPurchase}
                      className="h-9 text-xs disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                    >
                      {submittingPurchase ? (
                        <>
                          <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-1" />
                          <span>Creating Purchase Entry...</span>
                        </>
                      ) : (
                        'Create Purchase Entry'
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submittingPurchase}
                      className="h-9 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => {
                        setShowPurchaseForm(false);

                        // Reset to default items based on vendor category
                        if (isCylinderPurchaseCategory(vendor?.category?.slug || '', vendor?.category?.name || '')) {
                          // Reset to one empty item for cylinder purchase (matching gas purchase behavior)
                          setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '', status: 'EMPTY' }]);
                        } else if (vendor?.category?.slug === 'gas_purchase') {
                          setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0, category: '', cylinderCodes: '' }]);
                          // Reset price per 11.8kg
                          setPricePer11_8kg(0);
                        } else if (vendor?.category?.slug === 'vaporizer_purchase') {
                          // Start with one empty item row (matching cylinder purchase behavior)
                          setPurchaseItems([{ itemName: '', quantity: 0, unitPrice: 0, totalPrice: 0 }]);
                        } else if (vendor?.category?.slug === 'accessories_purchase') {
                          setPurchaseItems(defaultAccessoriesItems);
                        } else {
                          setPurchaseItems([{ itemName: '', quantity: 1, unitPrice: 0, totalPrice: 0 }]);
                        }

                        setPurchaseFormData({
                          invoiceNumber: '',
                          notes: '',
                          date: todayLocalDate(),
                          time: nowLocalTime(),
                          paidAmount: 0,
                          paymentMethod: 'CASH'
                        });
                        setUsedCodes(new Set()); // Reset used codes
                        setGrandTotalInput(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {/* Purchases List */}
          {(!vendor.purchase_entries || vendor.purchase_entries.length === 0) ? (
            <Card>
              <CardContent className="py-12 text-center">
                <ShoppingCartIcon className="w-16 h-16 mx-auto text-gray-400 mb-4" />
                <h3 className="text-lg font-medium text-gray-900 mb-2">
                  No purchase entries yet
                </h3>
                <p className="text-gray-500 mb-4">
                  Start by adding your first purchase entry
                </p>
                <Button
                  size="sm"
                  onClick={handleOpenPurchaseForm}
                  className="h-9 text-xs"
                >
                  <PlusIcon className="w-4 h-4 mr-2" />
                  Add First Purchase
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {getFilteredPurchaseEntries().map((purchase: any, index: number) => {
                // Find the globally most recent payment across the whole vendor
                const latestPayment = latestVendorPayment;

                // Check if the most recent payment was made for THIS purchase entry
                const hasMostRecentPayment = latestPayment && purchase.invoiceNumber
                  ? latestPayment.description?.includes(purchase.invoiceNumber)
                  : false;

                return (
                  <Card key={purchase.id} className={purchase.status === 'CANCELLED' ? 'opacity-75' : undefined}>
                    <CardContent className="p-3">
                      <div className="flex justify-between items-start mb-2">
                        <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="font-semibold text-gray-900 leading-tight">
                                {purchase.invoiceNumber || 'No Invoice Number'}
                              </h3>
                              {purchase.notes && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200">
                                  Bill / Ref: {purchase.notes}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-gray-500 mt-0.5">
                              {formatDateTime(purchase.purchaseDate)}
                            </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {/* Make Payment Button for Unpaid/Partial Entries */}
                          {(purchase.status === 'PENDING' || purchase.status === 'PARTIAL') && (
                            <Button
                              onClick={() => {
                                const entryTotal = Number(
                                  purchase.totalPrice ||
                                  purchase.items?.reduce(
                                    (sum: number, item: any) => sum + Number(item.totalPrice),
                                    0
                                  ) ||
                                  0
                                );
                                const paidForInvoice = getPaymentsForPurchase(purchase)
                                  .reduce((sum: number, payment: any) => sum + Number(payment.allocatedAmount ?? payment.amount ?? 0), 0);
                                const amountDue = purchase.amountDue !== undefined ? purchase.amountDue : Math.max(0, entryTotal - paidForInvoice);
                                setSelectedInvoiceNumber(purchase.invoiceNumber || null);
                                setSelectedEntryTotal(amountDue);
                                setShowPaymentModal(true);
                              }}
                              className="bg-green-600 hover:bg-green-700 text-white h-7 text-xs px-4"
                              size="sm"
                            >
                              <BanknotesIcon className="h-3 w-3 mr-1" />
                              Pay
                            </Button>
                          )}
                          {/* Undo for admin users on any active purchase */}
                          {isAdminUser &&
                            purchase.status !== 'CANCELLED' &&
                            purchase.purchaseBatch?.status !== 'UNDONE' && (
                              <Button
                                onClick={() => openUndoModal(purchase)}
                                variant="outline"
                                className="h-7 text-xs px-3 border-amber-300 text-amber-700 hover:bg-amber-50"
                                size="sm"
                              >
                                <ArrowUturnLeftIcon className="h-3 w-3 mr-1" />
                                Undo
                              </Button>
                            )}
                          <span
                            className={`px-2 py-0.5 text-xs font-medium rounded-full ${purchase.status === 'CANCELLED'
                              ? 'bg-gray-100 text-gray-700'
                              : purchase.status === 'PAID'
                                ? 'bg-green-100 text-green-700'
                                : purchase.status === 'PARTIAL'
                                  ? 'bg-yellow-100 text-yellow-700'
                                  : 'bg-red-100 text-red-700'
                              }`}
                          >
                            {purchase.status === 'CANCELLED' ? 'UNDONE' : purchase.status}
                          </span>
                        </div>
                      </div>

                      {/* Items Table */}
                      <div className="mb-2">
                        <table className="w-full text-xs">
                          <thead className="bg-gray-50">
                            <tr>
                              {vendor?.category?.slug === 'accessories_purchase' && (
                                <th className="px-4 py-1 text-left font-medium text-gray-700">
                                  Category
                                </th>
                              )}
                              <th className="px-4 py-1 text-left font-medium text-gray-700">
                                Item
                              </th>
                              <th className="px-4 py-1 text-right font-medium text-gray-700">
                                Qty
                              </th>
                              <th className="px-4 py-1 text-right font-medium text-gray-700">
                                Unit Price
                              </th>

                              <th className="px-4 py-1 text-right font-medium text-gray-700">
                                Total
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {(purchase.items || [purchase]).map((item: any, itemIndex: number) => {
                              // For accessories purchases, get category from itemDescription
                              // itemDescription stores the category name for accessories purchases (just like itemName stores the item name)
                              // This ensures category is always available even if vendor item is deleted
                              let categoryDisplay = '-';
                              if (vendor?.category?.slug === 'accessories_purchase') {
                                // itemDescription contains the category for accessories purchases
                                // This is stored when the purchase is created, so it persists even if vendor item is deleted
                                if (item.itemDescription && item.itemDescription.trim()) {
                                  categoryDisplay = item.itemDescription;
                                }
                              }

                              return (
                                <tr key={itemIndex} className="border-t border-gray-200">
                                  {vendor?.category?.slug === 'accessories_purchase' && (
                                    <td className="px-4 py-1 text-gray-600 font-medium">
                                      {categoryDisplay}
                                    </td>
                                  )}
                                  <td className="px-4 py-1">{item.itemName}</td>
                                  <td className="px-4 py-1 text-right">{item.quantity}</td>
                                  <td className="px-4 py-1 text-right">
                                    {formatCurrency(Number(item.unitPrice))}
                                  </td>

                                  <td className="px-4 py-1 text-right font-medium">
                                    {formatCurrency(Number(item.totalPrice))}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Purchase Summary */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-2 border-t border-gray-200">
                        <div>
                          <div className="text-xs text-gray-500 mb-1">Total Amount</div>
                          <div className="text-lg font-semibold text-gray-900">
                            {formatCurrency(Number(purchase.totalPrice || purchase.items?.reduce((sum: number, item: any) => sum + Number(item.totalPrice), 0) || 0))}
                          </div>
                        </div>

                        {/* Recent Payment Total */}
                        <div>
                          <div className="text-xs text-gray-500 mb-1">{hasMostRecentPayment ? 'Recent Payment Total' : 'Payment Total'}</div>
                          <div className="text-lg font-semibold text-green-600">
                            {formatCurrency(Number(purchase.totalPaid !== undefined ? purchase.totalPaid : 0))}
                          </div>
                        </div>

                        {/* Base Gas Rate (Price Per 11.8kg) */}
                        {purchase.purchaseBatch?.basePricePer11_8kg != null &&
                          Number(purchase.purchaseBatch.basePricePer11_8kg) > 0 && (
                            <div>
                              <div className="text-xs text-gray-500 mb-1">Price Per 11.8kg</div>
                              <div className="text-lg font-semibold text-blue-600">
                                {formatCurrency(Number(purchase.purchaseBatch.basePricePer11_8kg))}
                              </div>
                            </div>
                          )}

                      </div>

                      {/* Undo audit details */}
                      {purchase.status === 'CANCELLED' && purchase.purchaseBatch?.undoReason && (
                        <div className="mt-2 pt-2 border-t border-gray-200">
                          <h4 className="text-xs font-medium text-gray-700 mb-1">
                            Undo Reason
                          </h4>
                          <p className="text-xs text-gray-600">{purchase.purchaseBatch.undoReason}</p>
                          {purchase.purchaseBatch.undoneAt && (
                            <p className="text-[11px] text-gray-400 mt-1">
                              Undone on {formatDateTime(purchase.purchaseBatch.undoneAt)}
                            </p>
                          )}
                        </div>
                      )}

                      {/* Payments - Show payments specific to this purchase entry */}
                      {(() => {
                        const rawPayments = getPaymentsForPurchase(purchase);
                        const purchasePayments =
                          purchase.status === 'CANCELLED'
                            ? rawPayments
                            : getSortedActivePaymentsForPurchase(purchase);

                        return purchasePayments.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-gray-200">
                            <h4 className="text-xs font-medium text-gray-700 mb-1">
                              {hasMostRecentPayment ? 'Recent Payments' : 'Payments'}
                            </h4>
                            <div className="space-y-1">
                              {purchasePayments.slice(0, 3).map((payment: any) => {
                                const isEntryUndone = purchase.status === 'CANCELLED' || payment.status === 'CANCELLED';
                                const paymentDisplayAmount = payment.allocatedAmount !== undefined ? Number(payment.allocatedAmount) : Number(payment.amount || 0);
                                return (
                                  <div
                                    key={payment.id}
                                    className="flex justify-between text-xs"
                                  >
                                    <span className={isEntryUndone ? 'text-gray-400' : 'text-gray-600'}>
                                      {formatDateTime(payment.paymentDate)} - {formatWalletLabel(payment.method)}
                                    </span>
                                    <span className={isEntryUndone ? 'font-normal text-gray-400 line-through' : 'font-medium text-green-600'}>
                                      {formatCurrency(paymentDisplayAmount)}
                                    </span>
                                  </div>
                                );
                              })}
                              {purchasePayments.length > 3 && (
                                <p className="text-[11px] text-gray-400 pt-0.5">
                                  +{purchasePayments.length - 3} earlier payment{purchasePayments.length - 3 === 1 ? '' : 's'} ({purchasePayments.length} total)
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })()}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'items' && (
        <div>
          <div className="mb-6 flex justify-between items-center">
            <h2 className="text-xl font-semibold text-gray-900">
              Vendor Items
            </h2>
            <Button
              size="sm"
              onClick={() => setShowItemForm(!showItemForm)}
              className="flex items-center gap-2 h-9 text-xs"
            >
              <PlusIcon className="w-4 h-4" />
              Add Item
            </Button>
          </div>

          {/* Item Form */}
          {showItemForm && (
            <Card className="mb-6">
              <CardHeader>
                <CardTitle>Add New Item</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleAddItem} className="space-y-4">
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 text-xs ${itemGuidance.isCylinderOrGas
                      ? 'border-blue-200 bg-blue-50 text-blue-900'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                      }`}
                  >
                    {itemGuidance.bannerText}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Item Name *
                    </label>
                    <Input
                      value={itemFormData.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItemFormError(null);
                        setItemFormData({
                          ...itemFormData,
                          name: val.charAt(0).toUpperCase() + val.slice(1)
                        });
                      }}
                      placeholder={itemGuidance.namePlaceholder}
                      required
                      className="h-9 text-sm"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      {itemGuidance.nameHint}
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {itemGuidance.categoryLabel}
                    </label>
                    <Input
                      value={itemFormData.category}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItemFormError(null);
                        setItemFormData({
                          ...itemFormData,
                          category: val.charAt(0).toUpperCase() + val.slice(1)
                        });
                      }}
                      placeholder={itemGuidance.categoryPlaceholder}
                      required={itemGuidance.requireCategory}
                      className="h-9 text-sm"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      {itemGuidance.categoryHint}
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Description
                    </label>
                    <Input
                      value={itemFormData.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItemFormData({
                          ...itemFormData,
                          description: val.charAt(0).toUpperCase() + val.slice(1)
                        });
                      }}
                      placeholder="Item description"
                      className="h-9 text-sm"
                    />
                  </div>
                  {itemFormError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                      {itemFormError}
                    </div>
                  )}
                  <div className="flex gap-3">
                    <Button
                      type="submit"
                      size="sm"
                      className="h-9"
                      disabled={
                        !itemFormData.name.trim() ||
                        (itemGuidance.requireCategory && !itemFormData.category.trim())
                      }
                    >
                      Add Item
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9"
                      onClick={() => {
                        setShowItemForm(false);
                        setItemFormData({ name: '', description: '', category: '' });
                        setItemFormError(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {/* Items List */}
          {(!vendor.inventories || vendor.inventories.length === 0) ? (
            <Card>
              <CardContent className="py-12 text-center">
                <h3 className="text-lg font-medium text-gray-900 mb-2">
                  No items added yet
                </h3>
                <p className="text-gray-500 mb-4">
                  Add items to quickly select them when creating purchase entries
                </p>
                <Button
                  size="sm"
                  onClick={() => setShowItemForm(true)}
                  className="h-9 text-xs"
                >
                  <PlusIcon className="w-4 h-4 mr-2" />
                  Add First Item
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {vendor.inventories?.map((item) => (
                <Card key={item.id} className="hover:shadow-md transition-shadow">
                  <CardContent className="p-3">
                    <div className="flex justify-between items-start mb-0.5">
                      <h3 className="font-semibold text-gray-900 text-sm">
                        {item.name}
                      </h3>
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          onClick={() => handleEditItem(item)}
                          className="h-7 w-7 p-0 text-blue-600 hover:text-blue-700 hover:bg-blue-50"
                        >
                          <PencilIcon className="w-3 h-3" />
                        </Button>
                        {session?.user?.role === 'SUPER_ADMIN' && (
                          <Button
                            variant="outline"
                            onClick={() => handleDeleteItem(item.id)}
                            className="h-7 w-7 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                          >
                            <TrashIcon className="w-3 h-3" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {item.category && (
                      <p className="text-xs text-gray-500 mb-0.5">
                        {item.category}
                      </p>
                    )}
                    {item.description && (
                      <p className="text-xs text-gray-600">
                        {item.description}
                      </p>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'financial' && (
        <div>
          <div className="mb-6 flex justify-between items-center">
            <h2 className="text-xl font-semibold text-gray-900">
              Financial Report
            </h2>
            <div className="flex gap-3">
              <Button
                size="sm"
                onClick={() => setShowExportModal(true)}
                className="bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white font-semibold h-9 px-3 text-xs rounded-lg shadow-lg hover:shadow-xl transition-all duration-200"
              >
                <DocumentArrowDownIcon className="h-4 w-4 mr-2" />
                Export Report
              </Button>
              <div className="w-40">
                <CustomSelect
                  value={reportPeriod}
                  onChange={(val) => setReportPeriod(val)}
                  options={[
                    { label: 'All Time', value: 'all' },
                    { label: 'Today', value: 'daily' },
                    { label: 'This Week', value: 'weekly' },
                    { label: 'Two Weeks', value: 'twoWeeks' },
                    { label: 'This Month', value: 'monthly' },
                    { label: 'Two Months', value: 'twoMonths' },
                    { label: 'Six Months', value: 'sixMonths' },
                    { label: 'This Year', value: 'yearly' },
                  ]}
                  className="h-9"
                />
              </div>
            </div>
          </div>

          {financialReport ? (
            <div className="space-y-6">
              {/* Payment History */}
              {getFilteredPaymentHistory().length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <BanknotesIcon className="h-5 w-5 text-green-600" />
                      Payment History ({getFilteredPaymentHistory().length})
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      {getFilteredPaymentHistory().map((payment, index) => {
                        const isUndone = payment.status === 'CANCELLED';
                        const isDiscount = isVendorBalanceDiscountPayment(payment);
                        return (
                          <div
                            key={payment.id}
                            className={`border rounded-lg p-4 transition-all ${isUndone
                              ? 'bg-gray-50/70 border-gray-200 opacity-60'
                              : isDiscount
                                ? 'bg-gradient-to-r from-emerald-50/70 to-teal-50/70 border-emerald-200 hover:shadow-md'
                                : 'bg-gradient-to-r from-gray-50 to-blue-50 border-gray-200 hover:shadow-md'
                              }`}
                          >
                            <div className="flex items-start justify-between">
                              <div className="flex items-start gap-4">
                                <div className="flex-shrink-0">
                                  <div
                                    className={`w-12 h-12 rounded-full flex items-center justify-center ${isUndone
                                      ? 'bg-gray-200 text-gray-400'
                                      : isDiscount
                                        ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-lg'
                                        : 'bg-gradient-to-br from-green-400 to-green-600 text-white shadow-lg'
                                      }`}
                                  >
                                    {isDiscount ? <TagIcon className="h-6 w-6" /> : <BanknotesIcon className="h-6 w-6" />}
                                  </div>
                                </div>
                                <div className="flex-1">
                                  <div className="flex items-center gap-3 mb-2">
                                    <h4
                                      className={`text-xl font-bold ${isUndone ? 'text-gray-400 line-through' : 'text-gray-900'
                                        }`}
                                    >
                                      {formatCurrency(Number(payment.amount))}
                                    </h4>
                                    {isDiscount && (
                                      <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                                        Discount
                                      </span>
                                    )}
                                    <span
                                      className={`px-3 py-1 text-xs font-semibold rounded-full ${isUndone
                                        ? 'bg-gray-100 text-gray-500 border border-gray-200'
                                        : payment.status === 'COMPLETED'
                                          ? 'bg-green-100 text-green-800 border border-green-200'
                                          : 'bg-yellow-100 text-yellow-800 border border-yellow-200'
                                        }`}
                                    >
                                      {isUndone ? 'UNDONE' : payment.status}
                                    </span>
                                  </div>

                                  <div className={`grid grid-cols-1 md:grid-cols-2 gap-3 text-sm ${isUndone ? 'text-gray-400' : ''}`}>
                                    <div className="flex items-center gap-2">
                                      <span className={isUndone ? 'text-gray-400 font-medium' : 'text-gray-500 font-medium'}>Date:</span>
                                      <span className={isUndone ? 'text-gray-500 font-normal' : 'text-gray-700 font-semibold'}>
                                        {formatDateTime(payment.paymentDate)}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-2">
                                      <span className={isUndone ? 'text-gray-400 font-medium' : 'text-gray-500 font-medium'}>Method:</span>
                                      <span className={isUndone ? 'text-gray-500 font-normal' : 'text-gray-700 font-semibold'}>
                                        {formatWalletLabel(payment.method)}
                                      </span>
                                    </div>

                                    {payment.reference && (
                                      <div className="flex items-center gap-2">
                                        <span className={isUndone ? 'text-gray-400 font-medium' : 'text-gray-500 font-medium'}>Reference:</span>
                                        <span
                                          className={
                                            isUndone
                                              ? 'text-gray-500 bg-gray-100 px-2 py-1 rounded text-xs'
                                              : 'text-blue-600 font-semibold bg-blue-50 px-2 py-1 rounded text-xs'
                                          }
                                        >
                                          {payment.reference}
                                        </span>
                                      </div>
                                    )}

                                    <div className="flex items-center gap-2">
                                      <span className={isUndone ? 'text-gray-400 font-medium' : 'text-gray-500 font-medium'}>Transaction ID:</span>
                                      <span className="text-gray-500 font-mono text-xs bg-gray-100 px-2 py-1 rounded">
                                        {payment.id.slice(-8).toUpperCase()}
                                      </span>
                                    </div>
                                  </div>

                                  {payment.description && (
                                    <div
                                      className={`mt-3 p-3 rounded-lg border ${isUndone ? 'bg-gray-50/50 border-gray-200' : 'bg-white border-gray-100'
                                        }`}
                                    >
                                      <p className={`text-sm ${isUndone ? 'text-gray-400' : 'text-gray-600'}`}>
                                        <span className={`font-medium ${isUndone ? 'text-gray-400' : 'text-gray-700'}`}>Description:</span>{' '}
                                        {payment.description}
                                      </p>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-col items-end gap-2">
                                <div className="text-xs text-gray-400 font-medium">
                                  #{index + 1}
                                </div>
                                <div className="text-xs text-gray-400">
                                  {payment.createdAt ? new Date(payment.createdAt).toLocaleTimeString() : 'N/A'}
                                </div>
                                {isDiscount && !isUndone && isAdminUser && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setUndoDiscountReason('');
                                      setUndoDiscountError(null);
                                      setUndoDiscountTarget(payment);
                                    }}
                                    className="h-7 px-2.5 text-xs text-amber-700 border-amber-200 hover:bg-amber-50"
                                  >
                                    <ArrowUturnLeftIcon className="w-3.5 h-3.5 mr-1" />
                                    Undo
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          ) : (
            <Card>
              <CardContent className="py-12 text-center">
                <div className="text-lg">Loading financial report...</div>
              </CardContent>
            </Card>
          )
          }
        </div >
      )}

      {/* Payment Modal */}
      {
        vendor && (
          <VendorPaymentModal
            isOpen={showPaymentModal}
            onClose={() => {
              setShowPaymentModal(false);
              setSelectedInvoiceNumber(null);
              setSelectedEntryTotal(null);
            }}
            vendorId={vendorId}
            vendorName={vendor.companyName || vendor.name || 'Unknown Vendor'}
            outstandingBalance={vendor.financialSummary.outstandingBalance}
            onPaymentSuccess={handlePaymentSuccess}
            invoiceNumber={selectedInvoiceNumber || undefined}
            purchaseEntryTotal={selectedEntryTotal || undefined}
          />
        )
      }

      {/* Edit Vendor Modal */}
      {
        showEditModal && (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
            <div className="relative mx-auto p-6 border border-gray-100 w-full max-w-2xl shadow-2xl rounded-xl bg-white animate-in fade-in zoom-in-95 duration-150">
              <div>
                <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
                  <h3 className="text-lg font-bold text-gray-900">
                    Edit Vendor Details
                  </h3>
                  <button
                    onClick={() => setShowEditModal(false)}
                    className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                <form onSubmit={handleEditVendor} className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Vendor Name *
                      </label>
                      <Input
                        value={editFormData.name}
                        onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                        placeholder="e.g., Khattak Plant, Ali Dealer"
                        required
                        className="h-9 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Contact Person
                      </label>
                      <Input
                        value={editFormData.contactPerson}
                        onChange={(e) => setEditFormData({ ...editFormData, contactPerson: e.target.value })}
                        placeholder="Contact person name"
                        className="h-9 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Phone
                      </label>
                      <Input
                        value={editFormData.phone}
                        onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
                        placeholder="Phone number"
                        className="h-9 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Email
                      </label>
                      <Input
                        type="email"
                        value={editFormData.email}
                        onChange={(e) => setEditFormData({ ...editFormData, email: e.target.value })}
                        placeholder="Email address"
                        className="h-9 text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Address
                    </label>
                    <Input
                      value={editFormData.address}
                      onChange={(e) => setEditFormData({ ...editFormData, address: e.target.value })}
                      placeholder="Full address"
                      className="h-9 text-sm"
                    />
                  </div>
                  <div className="flex gap-3 pt-2">
                    <Button type="submit" size="sm" className="h-9">Update Vendor</Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9"
                      onClick={() => setShowEditModal(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )
      }

      {/* Edit Item Modal */}
      {
        showEditItemModal && (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
            <div className="relative mx-auto p-6 border border-gray-100 w-full max-w-2xl shadow-2xl rounded-xl bg-white animate-in fade-in zoom-in-95 duration-150">
              <div>
                <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
                  <h3 className="text-lg font-bold text-gray-900">
                    Edit Item
                  </h3>
                  <button
                    onClick={() => {
                      setShowEditItemModal(false);
                      setEditingItem(null);
                    }}
                    className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                <form onSubmit={handleUpdateItem} className="space-y-4">
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 text-xs ${itemGuidance.isCylinderOrGas
                      ? 'border-blue-200 bg-blue-50 text-blue-900'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                      }`}
                  >
                    {itemGuidance.bannerText}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Item Name *
                    </label>
                    <Input
                      value={editItemFormData.name}
                      onChange={(e) => {
                        setEditItemError(null);
                        setEditItemFormData({ ...editItemFormData, name: e.target.value });
                      }}
                      placeholder={itemGuidance.namePlaceholder}
                      required
                      className="h-9 text-sm"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      {itemGuidance.nameHint}
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {itemGuidance.categoryLabel}
                    </label>
                    <Input
                      value={editItemFormData.category}
                      onChange={(e) => {
                        setEditItemError(null);
                        setEditItemFormData({ ...editItemFormData, category: e.target.value });
                      }}
                      placeholder={itemGuidance.categoryPlaceholder}
                      required={itemGuidance.requireCategory}
                      className="h-9 text-sm"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      {itemGuidance.categoryHint}
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Description
                    </label>
                    <Input
                      value={editItemFormData.description}
                      onChange={(e) => setEditItemFormData({ ...editItemFormData, description: e.target.value })}
                      placeholder="Enter description"
                      className="h-9 text-sm"
                    />
                  </div>

                  {editItemError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                      {editItemError}
                    </div>
                  )}

                  <div className="flex gap-3 pt-2">
                    <Button
                      type="submit"
                      size="sm"
                      className="h-9"
                      disabled={
                        !editItemFormData.name.trim() ||
                        (itemGuidance.requireCategory && !editItemFormData.category.trim())
                      }
                    >
                      Update Item
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9"
                      onClick={() => {
                        setShowEditItemModal(false);
                        setEditingItem(null);
                        setEditItemError(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )
      }

      {/* Export Modal */}
      {
        vendor && (
          <VendorExportModal
            isOpen={showExportModal}
            onClose={() => setShowExportModal(false)}
            vendorName={vendor.companyName || vendor.name || 'Unknown Vendor'}
            vendorId={vendorId}
            purchaseEntries={vendor.purchase_entries || []}
            paymentHistory={directPayments}
            vendor={vendor}
          />
        )
      }

      {/* Delete Confirmation Modal */}
      {
        showDeleteConfirm && vendor && (() => {
          const vendorNetBalance = Math.round(Number(vendor.financialSummary?.netBalance || 0) * 100) / 100;
          const hasUnsettledBalance = vendorNetBalance !== 0;
          const vendorName = vendor.name || vendor.companyName || '';

          return (
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
              <div className="relative mx-auto p-0 border-0 w-full max-w-md shadow-2xl rounded-xl bg-white overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                <div className="p-6">
                  <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-red-100 mb-3">
                    <TrashIcon className="h-6 w-6 text-red-600" />
                  </div>
                  <div className="text-center">
                    <h3 className="text-lg font-bold text-gray-900 mb-1">
                      Delete Vendor
                    </h3>
                    <p className="text-xs text-gray-500 mb-4">
                      This action cannot be undone. This will permanently delete the vendor and all associated data.
                    </p>

                    {hasUnsettledBalance ? (
                      <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-left space-y-2 mb-5">
                        <p className="text-xs font-bold text-red-800 flex items-center gap-1.5">
                          <ExclamationTriangleIcon className="w-4 h-4 text-red-600 shrink-0" />
                          Deletion Blocked — Unsettled Balance
                        </p>
                        <p className="text-xs text-red-700 leading-relaxed">
                          This vendor has an active net balance of{' '}
                          <strong className="font-bold underline">
                            {formatCurrency(vendorNetBalance)} ({vendorNetBalance < 0 ? 'You Owe' : 'Vendor Owes You'})
                          </strong>.
                        </p>
                        <p className="text-[11px] text-red-600 leading-relaxed">
                          The net balance must be exactly <strong>Rs 0</strong> before this vendor can be deleted. Please settle outstanding payments or clear test records first.
                        </p>
                      </div>
                    ) : (
                      <div className="mb-4 text-left">
                        <p className="text-xs font-medium text-gray-700 mb-1.5">
                          To confirm, please type <span className="font-bold font-mono bg-gray-100 px-1 py-0.5 rounded text-gray-900 select-all">"{vendorName || 'Unnamed Vendor'}"</span> to proceed:
                        </p>
                        <Input
                          type="text"
                          value={deleteConfirmationName}
                          onChange={(e) => setDeleteConfirmationName(e.target.value)}
                          placeholder="Enter vendor name"
                          className="w-full h-9 text-sm border-gray-300 focus:ring-red-500 focus:border-red-500"
                          autoFocus
                        />
                        {deleteConfirmationName.trim() !== '' &&
                          deleteConfirmationName.trim().toLowerCase() !== vendorName.trim().toLowerCase() && (
                            <p className="mt-1.5 text-xs text-red-600">
                              The name does not match. Please type the exact vendor name.
                            </p>
                          )}
                      </div>
                    )}

                    <div className="flex justify-center space-x-3 pt-2 border-t border-gray-100">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-9 px-4 text-xs font-medium"
                        onClick={() => {
                          setShowDeleteConfirm(false);
                          setDeleteConfirmationName('');
                        }}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={handleDeleteVendor}
                        disabled={
                          hasUnsettledBalance ||
                          !vendorName ||
                          deleteConfirmationName.trim().toLowerCase() !== vendorName.trim().toLowerCase()
                        }
                        className="disabled:opacity-50 disabled:cursor-not-allowed h-9 px-4 text-xs font-medium shadow-sm"
                      >
                        Delete Vendor
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()
      }

      {/* Clear Vendor Records Modal (Super Admin only) */}
      {
        showClearRecordsModal && (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
            <div className="relative mx-auto border border-gray-100 w-full max-w-lg shadow-2xl rounded-xl bg-white overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between p-5 border-b border-gray-100 bg-gradient-to-r from-red-50 to-amber-50">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center text-red-600">
                    <ExclamationTriangleIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-gray-900">Clear Vendor Records</h3>
                    <p className="text-xs text-gray-500">Permanently clear test records for {vendor?.companyName || vendor?.name}</p>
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

              <form onSubmit={handleClearVendorRecords} className="p-6 space-y-4">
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
                    <li>The vendor profile (company name, contact, phone, bank details) <strong>will be kept</strong>.</li>
                    <li>All purchase history, line items, batches, and payment entries will be <strong>permanently deleted</strong>.</li>
                    <li className="text-red-600 font-semibold">
                      Removing these records will cause discrepancies in all dashboards, financial revenue/profit cards, wallets &amp; bank ledgers, and closing reports.
                    </li>
                    <li>Total purchases, total payments, and outstanding balance will <strong>reset to 0</strong>.</li>
                    <li>Physical warehouse inventory <strong>remains unchanged</strong>.</li>
                  </ul>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    Confirm Vendor Name <span className="text-red-500">*</span>
                  </label>
                  <p className="text-[11px] text-gray-500 mb-1.5">
                    Please type <strong className="text-gray-900 font-mono select-all bg-gray-100 px-1 py-0.5 rounded">{vendor?.name || vendor?.companyName}</strong> to confirm.
                  </p>
                  <Input
                    type="text"
                    value={confirmVendorNameInput}
                    onChange={(e) => setConfirmVendorNameInput(e.target.value)}
                    placeholder={`Type "${vendor?.name || vendor?.companyName}"`}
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
                    placeholder="e.g. Clearing test purchase records before production launch..."
                    required
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500 bg-white"
                    disabled={clearingRecords}
                  />
                  <p className="mt-1 text-[11px] text-gray-500">
                    This reason will be recorded in the system audit log.
                  </p>
                </div>

                <div className="flex justify-end gap-3 pt-3 border-t border-gray-100">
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
                      !(vendor?.name || vendor?.companyName) ||
                      confirmVendorNameInput.trim().toLowerCase() !== (vendor?.name || vendor?.companyName || '').trim().toLowerCase()
                    }
                    className="px-5 h-9 text-sm bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white font-medium shadow-sm transition-colors"
                  >
                    {clearingRecords ? 'Clearing Records...' : 'Confirm & Clear Records'}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        )
      }

      {/* Undo Payment / Purchase Modal */}
      {
        showUndoModal && undoTarget && (() => {
          const activePayments = getSortedActivePaymentsForPurchase(undoTarget);
          const latestPayment = activePayments[0] || null;
          const isPaymentMode = undoMode === 'payment' && !!latestPayment;
          const entryTotal = Number(undoTarget.totalPrice || 0);
          const currentPaid = Number(undoTarget.totalPaid || 0);
          const latestAllocated = latestPayment
            ? Number(latestPayment.allocatedAmount ?? latestPayment.amount ?? 0)
            : 0;
          const latestFullAmount = latestPayment ? Number(latestPayment.amount || 0) : 0;
          const isSplitAllocation =
            isPaymentMode && Math.abs(latestFullAmount - latestAllocated) > 0.01;
          const remainingPaidAfterUndo = Math.max(0, currentPaid - latestAllocated);
          const remainingDueAfterUndo = Math.max(0, entryTotal - remainingPaidAfterUndo);
          const nextStatusAfterUndo =
            remainingDueAfterUndo <= 10
              ? 'PAID'
              : remainingPaidAfterUndo > 0
                ? 'PARTIAL'
                : 'PENDING';

          return (
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
              <div className="relative mx-auto p-6 border border-gray-100 w-full max-w-lg shadow-2xl rounded-xl bg-white animate-in fade-in zoom-in-95 duration-150">
                <div>
                  <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
                    <div>
                      <h3 className="text-lg font-bold text-gray-900">
                        {isPaymentMode
                          ? `Undo Latest Payment${activePayments.length > 1 ? ` (${activePayments.length} of ${activePayments.length})` : ''}`
                          : 'Undo Purchase Entry'}
                      </h3>
                      <p className="text-[11px] font-medium text-amber-700 mt-0.5">
                        {isPaymentMode
                          ? 'Step-by-step undo: reversing latest payment only'
                          : 'Full entry undo: reversing inventory & entry'}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        if (undoSubmitting) return;
                        setShowUndoModal(false);
                        setUndoTarget(null);
                        setUndoError(null);
                      }}
                      className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>

                  <div className="space-y-3 mb-4">
                    {isPaymentMode ? (
                      <>
                        <p className="text-xs text-gray-600">
                          {activePayments.length > 1
                            ? `This will cancel only the latest payment below. The purchase entry, inventory, and your other ${activePayments.length - 1} payment${activePayments.length - 1 === 1 ? '' : 's'} will stay intact.`
                            : 'This will cancel the payment below. The purchase entry and inventory will stay intact.'}
                        </p>
                        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 text-xs space-y-1.5">
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Undoing</span>
                            <span className="font-semibold text-amber-800">Latest Payment</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Invoice</span>
                            <span className="font-semibold text-gray-900">{undoTarget.invoiceNumber || 'N/A'}</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Payment Amount</span>
                            <span className="font-semibold text-gray-900">
                              {formatCurrency(latestFullAmount)}
                            </span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Method</span>
                            <span className="font-semibold text-gray-900">
                              {formatWalletLabel(latestPayment.method)}
                            </span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Payment Date</span>
                            <span className="font-semibold text-gray-900">
                              {formatDateTime(latestPayment.paymentDate)}
                            </span>
                          </div>
                          <div className="pt-1.5 mt-1.5 border-t border-amber-200/70 flex justify-between gap-3">
                            <span className="text-gray-500">After Undo</span>
                            <span className="font-semibold text-gray-900">
                              Paid {formatCurrency(remainingPaidAfterUndo)} • Status: {nextStatusAfterUndo}
                            </span>
                          </div>
                        </div>
                        {isSplitAllocation && (
                          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                            Note: This {formatCurrency(latestFullAmount)} direct payment also covered other entries ({formatCurrency(latestAllocated)} applied here). Undoing it cancels the full payment.
                          </p>
                        )}
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={undoSubmitting}
                            onClick={() => {
                              setUndoMode('purchase');
                              setUndoError(null);
                            }}
                            className="text-[11px] font-medium text-gray-500 hover:text-red-600 underline underline-offset-2 transition-colors"
                          >
                            Or undo entire purchase entry instead →
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="text-xs text-gray-600">
                          {activePayments.length > 0
                            ? `This will reverse inventory changes, cancel all ${activePayments.length} linked payment${activePayments.length === 1 ? '' : 's'}, and mark the purchase as undone. The record remains visible for audit history.`
                            : 'No active payments remain on this entry. This will reverse inventory changes and mark the purchase as undone. The record remains visible for audit history.'}
                        </p>
                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs space-y-1.5">
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Undoing</span>
                            <span className="font-semibold text-red-700">Entire Purchase Entry</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Invoice</span>
                            <span className="font-semibold text-gray-900">{undoTarget.invoiceNumber || 'N/A'}</span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Purchase Amount</span>
                            <span className="font-semibold text-gray-900">
                              {formatCurrency(entryTotal)}
                            </span>
                          </div>
                          <div className="flex justify-between gap-3">
                            <span className="text-gray-500">Date</span>
                            <span className="font-semibold text-gray-900">{formatDateTime(undoTarget.purchaseDate)}</span>
                          </div>
                        </div>
                        {activePayments.length > 0 && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={undoSubmitting}
                              onClick={() => {
                                setUndoMode('payment');
                                setUndoError(null);
                              }}
                              className="text-[11px] font-medium text-amber-700 hover:text-amber-800 underline underline-offset-2 transition-colors"
                            >
                              ← Back to undo latest payment only
                            </button>
                          </div>
                        )}
                      </>
                    )}
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        Reason for undo *
                      </label>
                      <textarea
                        value={undoReason}
                        onChange={(e) => setUndoReason(e.target.value)}
                        rows={3}
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                        placeholder={
                          isPaymentMode
                            ? 'e.g. Wrong payment amount or method entered'
                            : 'e.g. Wrong quantity entered'
                        }
                        disabled={undoSubmitting}
                      />
                    </div>
                    {undoError && (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                        {undoError}
                      </div>
                    )}
                  </div>

                  <div className="flex gap-3 justify-end pt-3 border-t border-gray-100">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 px-4 text-xs font-medium"
                      disabled={undoSubmitting}
                      onClick={() => {
                        setShowUndoModal(false);
                        setUndoTarget(null);
                        setUndoError(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className={`h-9 px-4 text-xs font-medium text-white shadow-sm ${isPaymentMode
                        ? 'bg-amber-600 hover:bg-amber-700'
                        : 'bg-red-600 hover:bg-red-700'
                        }`}
                      disabled={undoSubmitting || !undoReason.trim()}
                      onClick={handleUndoPurchase}
                    >
                      {undoSubmitting
                        ? 'Undoing...'
                        : isPaymentMode
                          ? 'Undo Latest Payment'
                          : 'Confirm Undo Purchase'}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()
      }

      {/* Add Balance Discount Modal (Gas Purchase Vendors) */}
      {
        showBalanceDiscountModal && vendor && (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
            <div className="relative top-16 mx-auto p-0 border-0 w-11/12 max-w-md shadow-2xl rounded-xl bg-white overflow-hidden">
              <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
                <div>
                  <h3 className="text-xl font-bold text-gray-900">Add Balance Discount</h3>
                  <p className="text-sm text-gray-500">
                    Reduce what you owe this vendor. Recorded in payment history and can be undone.
                  </p>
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
                {balanceDiscountError && (
                  <div className="p-3 bg-red-50 border-l-4 border-red-500 rounded-lg">
                    <p className="text-sm font-medium text-red-800">{balanceDiscountError}</p>
                  </div>
                )}

                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900">
                  Balance owed:{' '}
                  <span className="font-semibold">{formatCurrency(getVendorOwedRupees())}</span>
                  . Does not deduct from cash/bank wallets or alter purchase prices.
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
                    onClick={() => setBalanceDiscountAmount(String(getVendorOwedRupees()))}
                    className="mt-1.5 text-[11px] font-medium text-emerald-700 hover:text-emerald-800"
                  >
                    Use full owed ({formatCurrency(getVendorOwedRupees())})
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">Reason (optional)</label>
                  <Input
                    type="text"
                    value={balanceDiscountReason}
                    onChange={(e) => setBalanceDiscountReason(e.target.value)}
                    placeholder="e.g. Settlement concession, round-off discount"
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
        )
      }

      {/* Undo Balance Discount Modal */}
      {
        undoDiscountTarget && (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
            <div className="relative mx-auto p-0 border-0 w-full max-w-md shadow-2xl rounded-xl bg-white overflow-hidden">
              <div className="p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-gray-900">Undo Balance Discount</h3>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Discount of {formatCurrency(Number(undoDiscountTarget.amount || 0))} will be reversed and added back to your owed balance.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUndoDiscountTarget(null)}
                    className="text-gray-400 hover:text-gray-600 p-1 rounded-md"
                  >
                    <XMarkIcon className="w-5 h-5" />
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1.5">
                    Reason for undo <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    value={undoDiscountReason}
                    onChange={(e) => setUndoDiscountReason(e.target.value)}
                    rows={3}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                    placeholder="e.g. Wrong discount amount entered"
                    disabled={undoDiscountSubmitting}
                  />
                </div>

                {undoDiscountError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {undoDiscountError}
                  </div>
                )}

                <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 px-4 text-xs"
                    disabled={undoDiscountSubmitting}
                    onClick={() => setUndoDiscountTarget(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="h-9 px-4 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                    disabled={undoDiscountSubmitting || !undoDiscountReason.trim()}
                    onClick={handleUndoBalanceDiscount}
                  >
                    {undoDiscountSubmitting ? 'Undoing...' : 'Confirm Undo Discount'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )
      }

      {confirmDialog}
    </div >
  );
}

