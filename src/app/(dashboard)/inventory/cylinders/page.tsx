"use client";

import { useState, useEffect, useCallback, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import {
  PlusIcon,
  MagnifyingGlassIcon,
  ArrowLeftIcon,
  ChartBarIcon,
  CubeIcon,
  TrashIcon,
  PencilSquareIcon,
  CurrencyDollarIcon,
} from '@heroicons/react/24/outline';
import { CustomSelect } from '@/components/ui/select-custom';
import { getCylinderTypeDisplayName, getCylinderWeight, generateCylinderTypeFromCapacity, isValidCylinderCapacity, normalizeTypeName, MAX_BULK_CYLINDER_QUANTITY } from '@/lib/cylinder-utils';
import { formatLocalDateInput } from '@/lib/financial-period';
import { getCylinderTypeOptions } from '@/lib/cylinder-types';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import { Skeleton } from '@/components/ui/skeleton';

interface Cylinder {
  id: string;
  code: string;
  cylinderType: string;
  typeName?: string | null; // Original type name entered by user
  capacity: number;
  currentStatus: string;
  location: string;
  storeId?: string;
  vehicleId?: string;
  purchaseDate: string | null;
  purchasePrice: number | null;
  lastMaintenanceDate: string | null;
  nextMaintenanceDate: string | null;
  store?: {
    name: string;
  };
  vehicle?: {
    vehicleNumber: string;
    driverName: string;
  };
}

interface CylinderTypeStats {
  type: string;
  typeEnum?: string;
  variantKey?: string;
  full: number;
  empty: number;
  maintenance: number;
  withCustomer: number;
  retired: number;
  total: number;
}

interface CylinderTypePurchaseValue {
  type: string;
  typeEnum?: string;
  variantKey?: string;
  purchaseValue: number;
  count: number;
}

export default function CylindersInventoryPage() {
  const router = useRouter();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  // Notifications link to e.g. `/inventory/cylinders?type=…`. Honour the
  // `type` param as the initial type filter so the user lands on the right
  // subset of cylinders. Falls back to 'ALL' when no param is present.
  const initialTypeFilter = searchParams?.get('type') || 'ALL';
  const [cylinders, setCylinders] = useState<Cylinder[]>([]);
  const [cylinderTypeStats, setCylinderTypeStats] = useState<CylinderTypeStats[]>([]);
  const [typePurchaseValues, setTypePurchaseValues] = useState<CylinderTypePurchaseValue[]>([]);
  const [totalPurchaseValue, setTotalPurchaseValue] = useState(0);
  const [totalCylinderCount, setTotalCylinderCount] = useState(0);
  const [activeBranchName, setActiveBranchName] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState(initialTypeFilter);
  const [locationFilter, setLocationFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkDeleteVariantKey, setBulkDeleteVariantKey] = useState('');
  const [bulkDeleteStatus, setBulkDeleteStatus] = useState('');
  const [bulkDeleteQuantity, setBulkDeleteQuantity] = useState<number | ''>('');
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [bulkEditVariantKey, setBulkEditVariantKey] = useState('');
  const [bulkEditStatus, setBulkEditStatus] = useState('');
  const [bulkEditQuantity, setBulkEditQuantity] = useState<number | ''>('');
  const [bulkEditPurchasePrice, setBulkEditPurchasePrice] = useState('');
  const [bulkEditLocation, setBulkEditLocation] = useState('');
  const [bulkEditPurchaseDate, setBulkEditPurchaseDate] = useState('');
  const [bulkEditNewStatus, setBulkEditNewStatus] = useState('');
  const [isBulkEditing, setIsBulkEditing] = useState(false);
  const [selectedCylinder, setSelectedCylinder] = useState<Cylinder | null>(null);
  const [isAddingCylinder, setIsAddingCylinder] = useState(false);
  const [cylinderTypeAndCapacity, setCylinderTypeAndCapacity] = useState('');
  const [editTypeAndCapacity, setEditTypeAndCapacity] = useState('');
  const [quantity, setQuantity] = useState<number | ''>('');
  const [newCylinderStatus, setNewCylinderStatus] = useState('');
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 100,
    total: 0,
    pages: 0
  });

  const filterKey = `${debouncedSearch}|${statusFilter}|${typeFilter}|${locationFilter}`;
  const prevFilterKeyRef = useRef(filterKey);
  if (prevFilterKeyRef.current !== filterKey) {
    prevFilterKeyRef.current = filterKey;
    if (pagination.page !== 1) {
      setPagination(prev => ({ ...prev, page: 1 }));
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  const fetchCylinders = useCallback(async (signal?: AbortSignal) => {
    try {
      setLoading(true);
      const params = new URLSearchParams({
        search: debouncedSearch,
        status: statusFilter === 'ALL' ? 'ALL' : statusFilter,
        type: typeFilter === 'ALL' ? 'ALL' : typeFilter,
        location: locationFilter === 'ALL' ? '' : locationFilter,
        page: pagination.page.toString(),
        limit: pagination.limit.toString()
      });

      const response = await fetch(`/api/inventory/cylinders?${params}`, {
        credentials: 'include',
        signal,
      });
      if (signal?.aborted) return;
      if (response.ok) {
        const data = await response.json();
        setCylinders(data.cylinders);
        setPagination(prev => {
          const pages = data.pagination?.pages ?? prev.pages;
          const total = data.pagination?.total ?? prev.total;
          const page = pages > 0 ? Math.min(prev.page, pages) : 1;
          return { ...prev, total, pages, page };
        });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Failed to fetch cylinders:', error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [debouncedSearch, statusFilter, typeFilter, locationFilter, pagination.page, pagination.limit]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCylinders(controller.signal);
    return () => controller.abort();
  }, [fetchCylinders]);

  const fetchCylinderTypeStats = async () => {
    try {
      const response = await fetch('/api/inventory/cylinders/stats', {
        credentials: 'include'
      });
      if (response.ok) {
        const data = await response.json();
        console.log('Cylinder type stats received:', data);
        // Deduplicate stats on frontend as well to prevent duplicates
        const statsMap = new Map<string, typeof data.stats[0]>();
        (data.stats || []).forEach((stat: typeof data.stats[0]) => {
          const key = stat.variantKey || `${stat.type}-${stat.typeEnum || 'unknown'}`;
          if (!statsMap.has(key)) {
            statsMap.set(key, stat);
          } else {
            // Merge counts if duplicate found
            const existing = statsMap.get(key)!;
            existing.full += stat.full;
            existing.empty += stat.empty;
            existing.withCustomer += stat.withCustomer;
            existing.retired += stat.retired;
            existing.maintenance += stat.maintenance;
            existing.total = existing.full + existing.empty + existing.retired + existing.maintenance;
            if (!existing.variantKey && stat.variantKey) existing.variantKey = stat.variantKey;
          }
        });
        // Sort stats to maintain consistent card positions
        // Sort by: 1) capacity (ascending), 2) typeName (alphabetically)
        const sortedStats = Array.from(statsMap.values()).sort((a, b) => {
          // Extract typeName and capacity from display type for sorting
          const aMatch = a.type.match(/^([^(]+)\s*\((\d+\.?\d*)kg\)/);
          const bMatch = b.type.match(/^([^(]+)\s*\((\d+\.?\d*)kg\)/);

          if (aMatch && bMatch) {
            const aTypeName = aMatch[1].trim().toLowerCase();
            const bTypeName = bMatch[1].trim().toLowerCase();
            const aCapacity = parseFloat(aMatch[2]);
            const bCapacity = parseFloat(bMatch[2]);

            // First sort by capacity (ascending)
            if (aCapacity !== bCapacity) {
              return aCapacity - bCapacity;
            }

            // If capacity is the same, sort by typeName alphabetically
            return aTypeName.localeCompare(bTypeName);
          }

          // Fallback: sort by display type string
          return a.type.localeCompare(b.type);
        });

        setCylinderTypeStats(sortedStats);
        setTypePurchaseValues(Array.isArray(data.typePurchaseValues) ? data.typePurchaseValues : []);
        setTotalPurchaseValue(Number(data.totalPurchaseValue || 0));
        setTotalCylinderCount(Number(data.totalCylinderCount || 0));
        setActiveBranchName(data.regionName || null);
      } else {
        console.error('Failed to fetch stats, status:', response.status);
        const errorData = await response.json().catch(() => ({}));
        console.error('Error data:', errorData);
      }
    } catch (error) {
      console.error('Failed to fetch cylinder type stats:', error);
    }
  };

  useEffect(() => {
    fetchCylinderTypeStats();
  }, []);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'FULL':
        return 'success';
      case 'EMPTY':
        return 'warning';
      case 'WITH_CUSTOMER':
        return 'info';
      case 'RETIRED':
        return 'secondary';
      default:
        return 'secondary';
    }
  };

  // Get cylinder type options for dropdowns - use stats to get all actual types including custom ones
  // Create a unique key for each type combination to enable proper filtering
  const typeFilterOptions = cylinderTypeStats.length > 0
    ? cylinderTypeStats.map((stat, index) => {
      // Use the display name (type) as the value so API can filter by typeName + capacity
      // The display name includes typeName and capacity, making it unique
      const uniqueKey = `type-${stat.type}-${index}`;
      return {
        value: stat.type, // Use display type (e.g., "Special (10kg)") for API filtering
        label: stat.type, // Use the display name from stats (e.g., "Special (10kg)", "Domestic (11.8kg)")
        typeEnum: stat.typeEnum, // Keep for reference
        key: uniqueKey // Unique key for React
      };
    })
    : getCylinderTypeOptions().map((opt, index) => ({
      value: opt.value, // For static options, use enum value
      label: opt.label,
      typeEnum: opt.value,
      key: `static-type-${opt.value}-${index}`
    }));

  const getTypeDisplayName = (type: string, capacity?: number, typeName?: string | null) => {
    // Priority 1: If typeName is provided (original name entered by user), use it with capacity
    // This takes absolute precedence - if user entered a custom name, use it
    // Check for typeName first, even if it's a single word like "Special"
    const trimmedTypeName = typeName ? String(typeName).trim() : '';
    if (trimmedTypeName && trimmedTypeName !== '' && trimmedTypeName !== 'Cylinder') {
      return `${trimmedTypeName} (${capacity || 'N/A'}kg)`;
    }

    // Priority 2: Check if this is a standard enum type that should display with a friendly name
    // Only use enum-based names if typeName is missing or empty (for existing cylinders without typeName)
    // If typeName exists but is "Cylinder", we still check the enum type
    if (!trimmedTypeName || trimmedTypeName === '' || trimmedTypeName === 'Cylinder') {
      if (type === 'DOMESTIC_11_8KG') {
        return `Domestic (${capacity !== undefined && capacity !== null ? capacity : 11.8}kg)`;
      } else if (type === 'STANDARD_15KG') {
        // Only show "Standard" if capacity matches 15kg AND no typeName was provided
        // If capacity is different (e.g., 10kg), it's a custom type stored with STANDARD_15KG fallback
        // In this case, we should have already handled it in Priority 1 if typeName exists
        const numCapacity = capacity !== undefined && capacity !== null ? Number(capacity) : null;
        if (numCapacity !== null && Math.abs(numCapacity - 15.0) > 0.1) {
          // Custom capacity - use actual capacity (no typeName, so use generic "Cylinder")
          return `Cylinder (${numCapacity}kg)`;
        }
        return `Standard (${numCapacity !== null ? numCapacity : 15}kg)`;
      } else if (type === 'COMMERCIAL_45_4KG') {
        return `Commercial (${capacity !== undefined && capacity !== null ? capacity : 45.4}kg)`;
      } else if (type === 'CYLINDER_6KG') {
        return `Cylinder (${capacity !== undefined && capacity !== null ? capacity : 6}kg)`;
      } else if (type === 'CYLINDER_30KG') {
        return `Cylinder (${capacity !== undefined && capacity !== null ? capacity : 30}kg)`;
      }
    }

    // Priority 3: If capacity is provided, check if it matches the expected capacity for this enum type
    // This handles custom cylinders that are stored with fallback enum but have different capacity
    // This is especially important for cylinders stored with STANDARD_15KG fallback but different capacity
    if (capacity !== undefined && capacity !== null) {
      const typeCapacity = getCylinderWeight(type);

      // If the capacity doesn't match the type's expected capacity, it's a custom type
      // Use the actual capacity for display instead of the enum-based name
      if (typeCapacity !== null && Math.abs(typeCapacity - capacity) > 0.1) {
        // Custom capacity - display based on actual capacity
        // If we have a typeName, it should have been handled in Priority 1
        // If no typeName, use generic "Cylinder" with actual capacity
        return `Cylinder (${capacity}kg)`;
      }
    }

    // Priority 4: Use the standard display name from utility function
    const standardDisplayName = getCylinderTypeDisplayName(type);
    return standardDisplayName;
  };

  const getLocationDisplay = (cylinder: Cylinder) => {
    if (cylinder.store) {
      return `Store: ${cylinder.store.name}`;
    }
    if (cylinder.vehicle) {
      return `Vehicle: ${cylinder.vehicle.vehicleNumber}`;
    }
    return cylinder.location || 'Not assigned';
  };

  const handleEditCylinder = (cylinder: Cylinder) => {
    if (session?.user?.role !== 'SUPER_ADMIN') return;
    setSelectedCylinder(cylinder);
    // Pre-populate the edit form with current typeName and capacity
    const capacity = cylinder.capacity || 0;

    // If typeName exists, use it directly
    if (cylinder.typeName && cylinder.typeName.trim()) {
      const initialValue = `${cylinder.typeName.trim()} ${capacity}kg`;
      setEditTypeAndCapacity(initialValue);
    } else {
      // If no typeName, extract from display name or use standard type name
      const displayName = getTypeDisplayName(cylinder.cylinderType, cylinder.capacity, cylinder.typeName);
      // Extract type name from display name (e.g., "Domestic (11.8kg)" -> "Domestic 11.8kg")
      // Remove parentheses and "kg" suffix, then reconstruct
      const nameMatch = displayName.match(/^([^(]+)\s*\(/);
      if (nameMatch) {
        const extractedName = nameMatch[1].trim();
        const initialValue = `${extractedName} ${capacity}kg`;
        setEditTypeAndCapacity(initialValue);
      } else {
        // Fallback: just use capacity
        setEditTypeAndCapacity(`${capacity}kg`);
      }
    }
    setShowEditForm(true);
  };

  const handleViewCylinder = (cylinder: Cylinder) => {
    setSelectedCylinder(cylinder);
    setShowViewModal(true);
  };

  const getSelectedBulkDeleteType = () =>
    cylinderTypeStats.find(
      (stat) => (stat.variantKey || stat.type) === bulkDeleteVariantKey
    ) || null;

  const getBulkDeleteAvailableCount = () => {
    if (!bulkDeleteVariantKey || !bulkDeleteStatus) return 0;
    const match = getSelectedBulkDeleteType();
    if (!match) return 0;
    if (bulkDeleteStatus === 'FULL') return match.full;
    if (bulkDeleteStatus === 'EMPTY') return match.empty;
    return 0;
  };

  const getSelectedBulkEditType = () =>
    cylinderTypeStats.find(
      (stat) => (stat.variantKey || stat.type) === bulkEditVariantKey
    ) || null;

  const getBulkEditAvailableCount = () => {
    if (!bulkEditVariantKey || !bulkEditStatus) return 0;
    const match = getSelectedBulkEditType();
    if (!match) return 0;
    if (bulkEditStatus === 'FULL') return match.full;
    if (bulkEditStatus === 'EMPTY') return match.empty;
    if (bulkEditStatus === 'WITH_CUSTOMER') return match.withCustomer;
    return 0;
  };

  const openBulkDeleteModal = () => {
    setBulkDeleteVariantKey('');
    setBulkDeleteStatus('');
    setBulkDeleteQuantity('');
    setShowBulkDeleteModal(true);
  };

  const openBulkEditModal = () => {
    setBulkEditVariantKey('');
    setBulkEditStatus('');
    setBulkEditQuantity('');
    setBulkEditPurchasePrice('');
    setBulkEditLocation('');
    setBulkEditPurchaseDate('');
    setBulkEditNewStatus('');
    setShowBulkEditModal(true);
  };

  const handleBulkEditCylinders = async () => {
    if (session?.user?.role !== 'SUPER_ADMIN') {
      alert('Only Super Admin can bulk edit cylinders.');
      return;
    }
    const selectedType = getSelectedBulkEditType();
    if (!bulkEditVariantKey || !selectedType) {
      alert('Please select a cylinder type.');
      return;
    }
    if (
      bulkEditStatus !== 'FULL' &&
      bulkEditStatus !== 'EMPTY' &&
      bulkEditStatus !== 'WITH_CUSTOMER'
    ) {
      alert('Please select a current status.');
      return;
    }
    const qty = typeof bulkEditQuantity === 'number' ? bulkEditQuantity : 0;
    const available = getBulkEditAvailableCount();
    if (qty < 1) {
      alert('Please enter a quantity of at least 1.');
      return;
    }
    if (available < 1) {
      alert('No cylinders available for this type and status.');
      return;
    }
    if (qty > available) {
      alert(`Only ${available} cylinder(s) available for this type and status.`);
      return;
    }

    const hasNewStatus =
      bulkEditStatus !== 'WITH_CUSTOMER' &&
      (bulkEditNewStatus === 'FULL' || bulkEditNewStatus === 'EMPTY');
    const hasPurchasePrice = bulkEditPurchasePrice.trim() !== '';
    const hasLocation =
      bulkEditStatus !== 'WITH_CUSTOMER' && bulkEditLocation.trim() !== '';
    const hasPurchaseDate = bulkEditPurchaseDate.trim() !== '';
    if (!hasNewStatus && !hasPurchasePrice && !hasLocation && !hasPurchaseDate) {
      alert(
        bulkEditStatus === 'WITH_CUSTOMER'
          ? 'Enter at least one field to update: purchase price or purchase date.'
          : 'Enter at least one field to update: new status, purchase price, location, or purchase date.'
      );
      return;
    }
    if (bulkEditStatus === 'WITH_CUSTOMER' && (bulkEditNewStatus === 'FULL' || bulkEditNewStatus === 'EMPTY')) {
      alert(
        'With-customer cylinder status can’t be changed here. Return the cylinder through a transaction to change its status.'
      );
      return;
    }
    if (bulkEditStatus === 'WITH_CUSTOMER' && bulkEditLocation.trim() !== '') {
      alert(
        'Location of with-customer cylinders can’t be changed here. Return the cylinder through a transaction first.'
      );
      return;
    }
    if (hasPurchasePrice) {
      const parsed = parseFloat(bulkEditPurchasePrice);
      if (!Number.isFinite(parsed) || parsed < 0) {
        alert('Please enter a valid purchase price (0 or greater).');
        return;
      }
    }

    const statusLabel = bulkEditStatus.replace('_', ' ').toLowerCase();
    const changeParts = [
      hasNewStatus ? `status → ${bulkEditNewStatus}` : null,
      hasPurchasePrice ? 'purchase price' : null,
      hasLocation ? 'location' : null,
      hasPurchaseDate ? 'purchase date' : null,
    ].filter(Boolean);
    if (
      !(await confirm({
        title: 'Bulk edit cylinders',
        description: `Update ${qty} ${statusLabel} ${selectedType.type} cylinder(s)?\n\nChanging: ${changeParts.join(', ')}\nBlank fields will be left unchanged.`,
        confirmLabel: 'OK',
        cancelLabel: 'Cancel',
        variant: 'default',
      }))
    ) {
      return;
    }

    setIsBulkEditing(true);
    try {
      const payload: Record<string, unknown> = {
        variantKey: selectedType.variantKey || bulkEditVariantKey,
        type: selectedType.type,
        status: bulkEditStatus,
        quantity: qty,
      };
      if (hasNewStatus) payload.newStatus = bulkEditNewStatus;
      if (hasPurchasePrice) payload.purchasePrice = parseFloat(bulkEditPurchasePrice);
      if (hasLocation) payload.location = bulkEditLocation.trim();
      if (hasPurchaseDate) payload.purchaseDate = bulkEditPurchaseDate;

      const response = await fetch('/api/inventory/cylinders/bulk-edit', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to update cylinders');
      }

      setShowBulkEditModal(false);
      setBulkEditVariantKey('');
      setBulkEditStatus('');
      setBulkEditQuantity('');
      setBulkEditPurchasePrice('');
      setBulkEditLocation('');
      setBulkEditPurchaseDate('');
      setBulkEditNewStatus('');
      setCylinderTypeStats([]);
      setTypePurchaseValues([]);
      setTotalPurchaseValue(0);
      setTotalCylinderCount(0);
      await Promise.all([fetchCylinders(), fetchCylinderTypeStats()]);
      alert(`Successfully updated ${data.updatedCount || qty} cylinder(s).`);
    } catch (error) {
      console.error('Bulk edit failed:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Failed to update cylinders'}`);
    } finally {
      setIsBulkEditing(false);
    }
  };

  const handleBulkDeleteCylinders = async () => {
    if (session?.user?.role !== 'SUPER_ADMIN') {
      alert('Only Super Admin can remove cylinders.');
      return;
    }
    const selectedType = getSelectedBulkDeleteType();
    if (!bulkDeleteVariantKey || !selectedType) {
      alert('Please select a cylinder type.');
      return;
    }
    if (bulkDeleteStatus !== 'FULL' && bulkDeleteStatus !== 'EMPTY') {
      alert('Please select status Full or Empty.');
      return;
    }
    const qty = typeof bulkDeleteQuantity === 'number' ? bulkDeleteQuantity : 0;
    const available = getBulkDeleteAvailableCount();
    if (qty < 1) {
      alert('Please enter a quantity of at least 1.');
      return;
    }
    if (qty > available) {
      alert(`Only ${available} ${bulkDeleteStatus.toLowerCase()} cylinder(s) available for this type.`);
      return;
    }

    const confirmed = await confirm({
      title: 'Remove cylinders',
      description: `Remove ${qty} ${bulkDeleteStatus.toLowerCase()} ${selectedType.type} cylinder(s) from inventory?\n\nThis cannot be undone.`,
      confirmLabel: 'OK',
      cancelLabel: 'Cancel',
      variant: 'destructive',
    });
    if (!confirmed) return;

    setIsBulkDeleting(true);
    try {
      const response = await fetch('/api/inventory/cylinders/bulk-delete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantKey: selectedType.variantKey || undefined,
          type: selectedType.type,
          typeEnum: selectedType.typeEnum,
          status: bulkDeleteStatus,
          quantity: qty,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || 'Failed to remove cylinders');
      }

      setShowBulkDeleteModal(false);
      setBulkDeleteVariantKey('');
      setBulkDeleteStatus('');
      setBulkDeleteQuantity('');
      await Promise.all([fetchCylinders(), fetchCylinderTypeStats()]);
      alert(`Successfully removed ${data.deletedCount || qty} cylinder(s).`);
    } catch (error) {
      console.error('Failed to bulk delete cylinders:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Failed to remove cylinders'}`);
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const handleAddCylinder = async (formData: any, qty: number = 1) => {
    if (session?.user?.role !== 'SUPER_ADMIN') return;
    if (isAddingCylinder) return; // Prevent multiple submissions

    setIsAddingCylinder(true);
    try {
      let successCount = 0;
      let errorCount = 0;

      if (qty > 1) {
        // One request: API generates sequential codes and inserts all rows together
        const response = await fetch('/api/inventory/cylinders/bulk-create', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...formData, quantity: qty }),
        });

        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
          throw new Error(result.error || 'Failed to add cylinders');
        }
        successCount = result.createdCount ?? qty;
      } else {
        try {
          const response = await fetch('/api/inventory/cylinders', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ...formData }),
          });

          if (!response.ok) {
            const errorData = await response.json();
            console.error('Error response:', errorData);
            throw new Error(errorData.error || 'Failed to create cylinder');
          }

          await response.json();
          successCount++;
        } catch (error) {
          console.error('Failed to add cylinder:', error);
          errorCount++;
        }
      }

      setShowAddForm(false);
      setCylinderTypeAndCapacity('');
      setQuantity('');
      setNewCylinderStatus('');
      setIsAddingCylinder(false);

      await Promise.all([
        fetchCylinders(),
        fetchCylinderTypeStats()
      ]);

      // Show appropriate success message
      if (qty === 1) {
        alert('Cylinder added successfully!');
      } else {
        if (errorCount === 0) {
          alert(`Successfully added ${successCount} cylinders!`);
        } else {
          alert(`Added ${successCount} cylinders successfully. ${errorCount} failed.`);
        }
      }
    } catch (error) {
      console.error('Failed to add cylinders:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Failed to add cylinders'}`);
    } finally {
      setIsAddingCylinder(false);
    }
  };

  const handleUpdateCylinder = async (formData: any) => {
    if (!selectedCylinder) return;

    try {
      // Parse the type and capacity input (same logic as add form)
      const inputValue = editTypeAndCapacity.trim();

      if (!inputValue) {
        alert('Please enter cylinder type and capacity (e.g., "Domestic 11.8", "Standard 15", "12kg").');
        return;
      }

      // Extract capacity from input
      const capacityMatch = inputValue.match(/(\d+\.?\d*)/);

      if (!capacityMatch) {
        alert('Please include a capacity value in your input (e.g., "Domestic 11.8", "Standard 15", "12kg").');
        return;
      }

      const capacityValue = parseFloat(capacityMatch[1]);

      // Validate capacity
      if (isNaN(capacityValue) || capacityValue <= 0) {
        alert('Please enter a valid capacity (greater than 0).');
        return;
      }

      if (!isValidCylinderCapacity(capacityValue)) {
        alert('Capacity must be between 0.1 and 100 kg. Please enter a valid capacity.');
        return;
      }

      // Extract type name from input
      // IMPORTANT: Normalize to consistent case to ensure "special" and "Special" are treated the same
      const typeNameMatch = inputValue.match(/^([A-Za-z]+(?:\s+[A-Za-z]+)*)/);
      const extractedTypeName = typeNameMatch ? typeNameMatch[1].trim() : 'Cylinder';
      const typeName = normalizeTypeName(extractedTypeName) || 'Cylinder';

      // Generate enum type dynamically from capacity - fully flexible approach
      // No hardcoded type mappings - works for any capacity
      const finalCylinderType = generateCylinderTypeFromCapacity(capacityValue);

      if (
        formData.purchasePrice === undefined ||
        formData.purchasePrice === null ||
        String(formData.purchasePrice).trim() === ''
      ) {
        alert('Please enter a purchase price.');
        return;
      }
      const parsedPurchasePrice = parseFloat(String(formData.purchasePrice));
      if (!Number.isFinite(parsedPurchasePrice) || parsedPurchasePrice < 0) {
        alert('Please enter a valid purchase price (0 or greater).');
        return;
      }

      const updateData = {
        typeName: typeName,
        cylinderType: finalCylinderType,
        capacity: capacityValue,
        currentStatus: formData.currentStatus,
        location: formData.location,
        purchaseDate: formData.purchaseDate || null,
        purchasePrice: parsedPurchasePrice,
        lastMaintenanceDate: formData.lastMaintenanceDate || null,
        nextMaintenanceDate: formData.nextMaintenanceDate || null
      };

      const response = await fetch(`/api/inventory/cylinders/${selectedCylinder.id}`, {
        method: 'PUT',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updateData),
      });

      if (!response.ok) {
        throw new Error('Failed to update cylinder');
      }

      // Refresh both cylinders list and statistics
      // Clear stats first to prevent showing stale data
      setCylinderTypeStats([]);
      setTypePurchaseValues([]);
      setTotalPurchaseValue(0);
      setTotalCylinderCount(0);
      await Promise.all([
        fetchCylinders(),
        fetchCylinderTypeStats()
      ]);

      setShowEditForm(false);
      setSelectedCylinder(null);
      setEditTypeAndCapacity('');
      alert('Cylinder updated successfully!');
    } catch (error) {
      console.error('Failed to update cylinder:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Failed to update cylinder'}`);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center space-x-4">
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push('/inventory')}
            className="flex items-center justify-center h-9 w-9 p-0 shrink-0 -ml-2"
            aria-label="Back"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Cylinders Inventory</h1>
            <p className="mt-2 text-gray-600 font-medium">
              Total cylinders inventory by type and status
            </p>
          </div>
        </div>
        {session?.user?.role === 'SUPER_ADMIN' && (
          <div className="mt-4 sm:mt-0">
            <Button
              onClick={() => setShowAddForm(true)}
              size="sm"
              className="bg-blue-600 hover:bg-blue-700 text-white shadow-sm h-9"
            >
              <PlusIcon className="w-4 h-4 mr-2" />
              Add Cylinder
            </Button>
          </div>
        )}
      </div>

      {/* Value summary: per-type cards (dynamic) then Total Cylinders Value / Total Cylinders */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {typePurchaseValues.map((row) => (
          <Card
            key={row.variantKey || `${row.type}-${row.typeEnum || 'unknown'}`}
            className="border-0 shadow-sm bg-white/80 backdrop-blur-sm"
          >
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 pt-3 px-3">
              <CardTitle className="text-xs font-semibold text-gray-600 truncate pr-1" title={row.type}>
                {row.type} Value
              </CardTitle>
              <CurrencyDollarIcon className="w-4 h-4 text-emerald-500 flex-shrink-0" />
            </CardHeader>
            <CardContent className="px-3 pb-3">
              <div className="text-lg font-bold text-gray-900 mb-1 tabular-nums">
                PKR {Number(row.purchaseValue || 0).toLocaleString()}
              </div>
              <p className="text-[11px] text-gray-500">
                {row.count} cylinder{row.count === 1 ? '' : 's'}
              </p>
            </CardContent>
          </Card>
        ))}

        <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 pt-3 px-3">
            <CardTitle className="text-xs font-semibold text-gray-600 truncate pr-1">
              Total Cylinders Value
            </CardTitle>
            <CurrencyDollarIcon className="w-4 h-4 text-emerald-600 flex-shrink-0" />
          </CardHeader>
          <CardContent className="px-3 pb-3">
            <div className="text-lg font-bold text-gray-900 mb-1 tabular-nums">
              PKR {totalPurchaseValue.toLocaleString()}
            </div>
            <p className="text-[11px] text-gray-500 truncate" title={activeBranchName || undefined}>
              {activeBranchName
                ? `All cylinders in this ${activeBranchName}`
                : 'All cylinders in this branch'}
            </p>
          </CardContent>
        </Card>

        <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 pt-3 px-3">
            <CardTitle className="text-xs font-semibold text-gray-600 truncate pr-1">
              Total Cylinders
            </CardTitle>
            <CubeIcon className="w-4 h-4 text-blue-500 flex-shrink-0" />
          </CardHeader>
          <CardContent className="px-3 pb-3">
            <div className="text-lg font-bold text-gray-900 mb-1 tabular-nums">
              {totalCylinderCount.toLocaleString()}
            </div>
            <p className="text-[11px] text-gray-500">
              Entire fleet in this branch
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Type Statistics */}
      {cylinderTypeStats.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {cylinderTypeStats.map((stat, index) => {
            // Use a stable key based on type and capacity to maintain position
            // Extract capacity for a more stable key
            const capacityMatch = stat.type.match(/\((\d+\.?\d*)kg\)/);
            const capacity = capacityMatch ? capacityMatch[1] : '0';
            const typeNameMatch = stat.type.match(/^([^(]+)/);
            const typeName = typeNameMatch ? typeNameMatch[1].trim().toLowerCase() : 'unknown';
            const stableKey = `${typeName}-${capacity}-${stat.typeEnum || 'unknown'}`;

            return (
              <Card key={stableKey} className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 pt-3 px-3">
                  <CardTitle className="text-xs font-semibold text-gray-600 truncate pr-1">
                    {stat.type}
                  </CardTitle>
                  <CubeIcon className="w-4 h-4 text-gray-400 flex-shrink-0" />
                </CardHeader>
                <CardContent className="px-3 pb-3">
                  <div className="text-lg font-bold text-gray-900 mb-2">{stat.total}</div>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between items-center">
                      <div className="flex items-center space-x-1.5">
                        <div className="w-1.5 h-1.5 bg-green-500 rounded-full"></div>
                        <span className="text-green-600 font-medium">Full</span>
                      </div>
                      <span className="font-semibold text-gray-700">{stat.full}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <div className="flex items-center space-x-1.5">
                        <div className="w-1.5 h-1.5 bg-orange-500 rounded-full"></div>
                        <span className="text-orange-600 font-medium">Empty</span>
                      </div>
                      <span className="font-semibold text-gray-700">{stat.empty}</span>
                    </div>
                    {stat.withCustomer > 0 && (
                      <div className="flex justify-between items-center">
                        <div className="flex items-center space-x-1.5">
                          <div className="w-1.5 h-1.5 bg-blue-500 rounded-full"></div>
                          <span className="text-blue-600 font-medium">With Customer</span>
                        </div>
                        <span className="font-semibold text-gray-700">{stat.withCustomer}</span>
                      </div>
                    )}
                    {stat.retired > 0 && (
                      <div className="flex justify-between items-center">
                        <div className="flex items-center space-x-1.5">
                          <div className="w-1.5 h-1.5 bg-gray-500 rounded-full"></div>
                          <span className="text-gray-600 font-medium">Retired</span>
                        </div>
                        <span className="font-semibold text-gray-700">{stat.retired}</span>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
          <CardContent className="p-6 text-center">
            <p className="text-gray-500">No cylinder statistics available. Add cylinders to see statistics.</p>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <Card className="border shadow-sm bg-white">
        <CardContent className="p-5">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input
                placeholder="Search cylinders..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10 h-9 border-gray-300 focus:border-blue-500 focus:ring-blue-500 text-sm"
              />
            </div>
            <div className="flex gap-2 min-w-48 items-center">
              <div className="flex-1 min-w-[140px]">
                <CustomSelect
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: "ALL", label: "All Status" },
                    { value: "FULL", label: "Full" },
                    { value: "EMPTY", label: "Empty" }
                  ]}
                  placeholder="All Status"
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <CustomSelect
                  value={typeFilter}
                  onChange={setTypeFilter}
                  options={[
                    { value: "ALL", label: "All Types" },
                    ...typeFilterOptions.map(opt => ({ value: opt.value, label: opt.label }))
                  ]}
                  placeholder="All Types"
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Cylinders Table */}
      <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-lg font-semibold text-gray-900">
            Cylinders Inventory ({pagination.total} total)
          </CardTitle>
          {session?.user?.role === 'SUPER_ADMIN' && (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openBulkEditModal}
                title="Bulk Edit"
                aria-label="Bulk Edit"
                className="h-9 w-9 p-0 border-blue-200 text-blue-700 hover:bg-blue-50 hover:text-blue-800"
              >
                <PencilSquareIcon className="w-4 h-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openBulkDeleteModal}
                title="Remove Cylinders"
                aria-label="Remove Cylinders"
                className="h-9 w-9 p-0 border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
              >
                <TrashIcon className="w-4 h-4" />
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Cylinder Code
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Type
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Location
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Purchase Date
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Last Maintenance
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i} className="animate-pulse border-b border-slate-100">
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-4 w-24" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-5 w-28 rounded-full" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-5 w-20 rounded-full" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-4 w-32" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-4 w-24" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Skeleton className="h-4 w-20" />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Skeleton className="h-7 w-16 rounded ml-auto" />
                      </td>
                    </tr>
                  ))
                ) : cylinders.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-4 text-center text-gray-500">
                      No cylinders found matching your criteria.
                    </td>
                  </tr>
                ) : (
                  cylinders.map((cylinder) => (
                    <tr key={cylinder.id} className="hover:bg-gray-50 border-b">
                      <td className="px-4 py-2 whitespace-nowrap">
                        <div className="text-sm font-semibold text-gray-900">{cylinder.code}</div>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        <Badge variant="secondary" className="font-semibold text-xs py-0 px-2 h-5">
                          {getTypeDisplayName(cylinder.cylinderType, cylinder.capacity, cylinder.typeName)}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        <Badge variant={getStatusColor(cylinder.currentStatus) as any} className="font-semibold text-xs py-0 px-2 h-5">
                          {cylinder.currentStatus.replace('_', ' ')}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-xs text-gray-700">
                        {getLocationDisplay(cylinder)}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-xs text-gray-700">
                        {cylinder.purchaseDate ? new Date(cylinder.purchaseDate).toLocaleDateString() : 'N/A'}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-xs text-gray-700">
                        {cylinder.lastMaintenanceDate ? new Date(cylinder.lastMaintenanceDate).toLocaleDateString() : 'N/A'}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-sm font-medium">
                        <div className="flex space-x-2">
                          {session?.user?.role === 'SUPER_ADMIN' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleEditCylinder(cylinder)}
                              className="h-7 text-xs px-2"
                            >
                              Edit
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleViewCylinder(cylinder)}
                            className="h-7 text-xs px-2"
                          >
                            View
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          <div className="flex items-center justify-between px-6 py-4 border-t">
            <div className="flex items-center space-x-4">
              <span className="text-sm text-gray-700">
                Showing {((pagination.page - 1) * pagination.limit) + 1} to {Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total} cylinders
              </span>
              <div className="flex items-center space-x-2">
                <label htmlFor="pageSize" className="text-sm text-gray-700">Show:</label>
                <select
                  id="pageSize"
                  value={pagination.limit}
                  onChange={(e) => setPagination(prev => ({ ...prev, limit: parseInt(e.target.value), page: 1 }))}
                  className="px-2 py-1 text-sm border rounded-md focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                  <option value={500}>500</option>
                </select>
                <span className="text-sm text-gray-700">per page</span>
              </div>
            </div>
            {pagination.pages > 1 && (
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => setPagination(prev => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                  disabled={pagination.page === 1}
                  className="px-3 py-1 text-sm border rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <span className="text-sm text-gray-700">
                  Page {pagination.page} of {pagination.pages}
                </span>
                <button
                  onClick={() => setPagination(prev => ({ ...prev, page: Math.min(prev.pages, prev.page + 1) }))}
                  disabled={pagination.page === pagination.pages}
                  className="px-3 py-1 text-sm border rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Bulk Edit Cylinders Modal — SUPER_ADMIN only */}
      {showBulkEditModal && session?.user?.role === 'SUPER_ADMIN' && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-md shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Bulk Edit Cylinders</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Change status, purchase price, location, or purchase date by type
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => !isBulkEditing && setShowBulkEditModal(false)}
                disabled={isBulkEditing}
                className="h-8 w-8 p-0 rounded-full"
              >
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Cylinder Type <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  value={bulkEditVariantKey}
                  onChange={(val) => {
                    setBulkEditVariantKey(val);
                    setBulkEditQuantity('');
                  }}
                  options={cylinderTypeStats
                    .filter((stat) => !!(stat.variantKey || stat.type))
                    .map((stat) => ({
                      value: stat.variantKey || stat.type,
                      label: stat.type,
                    }))}
                  placeholder="Select type"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Current Status <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  value={bulkEditStatus}
                  onChange={(val) => {
                    setBulkEditStatus(val);
                    setBulkEditQuantity('');
                    // With-customer: status and location cannot be changed via bulk edit
                    setBulkEditNewStatus('');
                    if (val === 'WITH_CUSTOMER') setBulkEditLocation('');
                  }}
                  options={[
                    { value: 'FULL', label: 'Full' },
                    { value: 'EMPTY', label: 'Empty' },
                    { value: 'WITH_CUSTOMER', label: 'With Customer' },
                  ]}
                  placeholder="Select current status"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Quantity <span className="text-red-500">*</span>
                </label>
                <Input
                  type="number"
                  min={1}
                  max={Math.max(1, getBulkEditAvailableCount())}
                  value={bulkEditQuantity}
                  onChange={(e) => {
                    if (e.target.value === '') {
                      setBulkEditQuantity('');
                      return;
                    }
                    const value = parseInt(e.target.value, 10);
                    if (!isNaN(value)) {
                      const max = getBulkEditAvailableCount();
                      setBulkEditQuantity(max > 0 ? Math.min(max, Math.max(1, value)) : value);
                    }
                  }}
                  placeholder="0"
                  className="h-9"
                  disabled={!bulkEditVariantKey || !bulkEditStatus}
                />
                <p className="mt-1 text-xs text-gray-500">
                  {bulkEditVariantKey && bulkEditStatus
                    ? `Available: ${getBulkEditAvailableCount()}`
                    : 'Select type and status to see available quantity'}
                </p>
              </div>
              <div className="border-t border-gray-100 pt-4 space-y-4">
                <p className="text-xs text-gray-500">
                  Leave a field blank to keep its current value. At least one field is required.
                </p>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Change Status To
                  </label>
                  {bulkEditStatus === 'WITH_CUSTOMER' ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      With-customer cylinder status can’t be changed here. Return the cylinder
                      through a transaction to change its status.
                    </div>
                  ) : (
                    <CustomSelect
                      value={bulkEditNewStatus}
                      onChange={setBulkEditNewStatus}
                      options={[
                        { value: '', label: 'Keep current status' },
                        ...(bulkEditStatus !== 'FULL'
                          ? [{ value: 'FULL', label: 'Full' }]
                          : []),
                        ...(bulkEditStatus !== 'EMPTY'
                          ? [{ value: 'EMPTY', label: 'Empty' }]
                          : []),
                      ]}
                      placeholder="Keep current status"
                      disabled={!bulkEditStatus}
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Purchase Price (PKR)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={bulkEditPurchasePrice}
                    onChange={(e) => setBulkEditPurchasePrice(e.target.value)}
                    placeholder="Leave blank to keep"
                    className="h-9"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Location
                  </label>
                  {bulkEditStatus === 'WITH_CUSTOMER' ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      Location of with-customer cylinders can’t be changed here. Return the
                      cylinder through a transaction first.
                    </div>
                  ) : (
                    <Input
                      type="text"
                      value={bulkEditLocation}
                      onChange={(e) => setBulkEditLocation(e.target.value)}
                      placeholder="Leave blank to keep"
                      className="h-9"
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Purchase Date
                  </label>
                  <Input
                    type="date"
                    value={bulkEditPurchaseDate}
                    onChange={(e) => setBulkEditPurchaseDate(e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>
              <div className="flex justify-end space-x-3 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setShowBulkEditModal(false)}
                  disabled={isBulkEditing}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleBulkEditCylinders}
                  disabled={
                    isBulkEditing ||
                    !bulkEditVariantKey ||
                    !bulkEditStatus ||
                    !bulkEditQuantity ||
                    getBulkEditAvailableCount() < 1 ||
                    (bulkEditNewStatus !== 'FULL' &&
                      bulkEditNewStatus !== 'EMPTY' &&
                      bulkEditPurchasePrice.trim() === '' &&
                      (bulkEditStatus === 'WITH_CUSTOMER' ||
                        bulkEditLocation.trim() === '') &&
                      bulkEditPurchaseDate.trim() === '')
                  }
                  className="bg-blue-600 hover:bg-blue-700 text-white"
                >
                  {isBulkEditing ? 'Updating...' : 'Update Cylinders'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Remove Cylinders Modal — SUPER_ADMIN only */}
      {showBulkDeleteModal && session?.user?.role === 'SUPER_ADMIN' && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-md shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Remove Cylinders</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Remove inventory cylinders by type, status, and quantity (not with customers)
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => !isBulkDeleting && setShowBulkDeleteModal(false)}
                disabled={isBulkDeleting}
                className="h-8 w-8 p-0 rounded-full"
              >
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Cylinder Type <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  value={bulkDeleteVariantKey}
                  onChange={(val) => {
                    setBulkDeleteVariantKey(val);
                    setBulkDeleteQuantity('');
                  }}
                  options={cylinderTypeStats
                    .filter((stat) => !!(stat.variantKey || stat.type))
                    .map((stat) => ({
                      value: stat.variantKey || stat.type,
                      label: stat.type,
                    }))}
                  placeholder="Select type"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Status <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  value={bulkDeleteStatus}
                  onChange={(val) => {
                    setBulkDeleteStatus(val);
                    setBulkDeleteQuantity('');
                  }}
                  options={[
                    { value: 'FULL', label: 'Full' },
                    { value: 'EMPTY', label: 'Empty' },
                  ]}
                  placeholder="Select status"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                  Quantity <span className="text-red-500">*</span>
                </label>
                <Input
                  type="number"
                  min={1}
                  max={Math.max(1, getBulkDeleteAvailableCount())}
                  value={bulkDeleteQuantity}
                  onChange={(e) => {
                    if (e.target.value === '') {
                      setBulkDeleteQuantity('');
                      return;
                    }
                    const value = parseInt(e.target.value, 10);
                    if (!isNaN(value)) {
                      const max = getBulkDeleteAvailableCount();
                      setBulkDeleteQuantity(max > 0 ? Math.min(max, Math.max(1, value)) : value);
                    }
                  }}
                  placeholder="0"
                  className="h-9"
                  disabled={!bulkDeleteVariantKey || !bulkDeleteStatus}
                />
                <p className="mt-1 text-xs text-gray-500">
                  {bulkDeleteVariantKey && bulkDeleteStatus
                    ? `Available in inventory: ${getBulkDeleteAvailableCount()}`
                    : 'Select type and status to see available quantity'}
                </p>
              </div>
              <div className="flex justify-end space-x-3 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setShowBulkDeleteModal(false)}
                  disabled={isBulkDeleting}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleBulkDeleteCylinders}
                  disabled={
                    isBulkDeleting ||
                    !bulkDeleteVariantKey ||
                    !bulkDeleteStatus ||
                    !bulkDeleteQuantity ||
                    getBulkDeleteAvailableCount() < 1
                  }
                  className="min-w-[140px] bg-red-600 hover:bg-red-700 text-white"
                >
                  {isBulkDeleting ? 'Removing...' : 'Remove Cylinders'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add Cylinder Modal — SUPER_ADMIN only */}
      {showAddForm && session?.user?.role === 'SUPER_ADMIN' && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-md shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Add New Cylinder</h3>
                <p className="text-xs text-gray-500 mt-0.5">Enter cylinder details below</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowAddForm(false)} className="h-8 w-8 p-0 rounded-full">
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>
            <div className="p-6">
              <form className="space-y-4" onSubmit={(e) => {
                e.preventDefault();
                console.log('Form submitted!');

                try {
                  const form = e.currentTarget;
                  console.log('Form element:', form);

                  // Get form values
                  const currentStatus = form.currentStatus?.value;
                  const location = form.location?.value;
                  const purchaseDate = form.purchaseDate?.value;
                  const purchasePrice = form.purchasePrice?.value;

                  console.log('Raw form values:', {
                    cylinderTypeAndCapacity,
                    quantity,
                    currentStatus,
                    location,
                    purchaseDate,
                    purchasePrice
                  });

                  // Validate required fields
                  if (!currentStatus) {
                    alert('Please select a status');
                    return;
                  }

                  if (!location) {
                    alert('Please enter a location');
                    return;
                  }

                  // Purchase price is mandatory when adding cylinders to inventory
                  if (purchasePrice === undefined || purchasePrice === null || String(purchasePrice).trim() === '') {
                    alert('Please enter a purchase price.');
                    return;
                  }
                  const parsedPurchasePrice = parseFloat(String(purchasePrice));
                  if (!Number.isFinite(parsedPurchasePrice) || parsedPurchasePrice < 0) {
                    alert('Please enter a valid purchase price (0 or greater).');
                    return;
                  }

                  // Handle combined type and capacity input
                  const inputValue = cylinderTypeAndCapacity.trim();

                  // Validate input
                  if (!inputValue) {
                    alert('Please enter cylinder type and capacity (e.g., "Domestic 11.8", "Standard 15", "12kg", or "Custom 12.5").');
                    return;
                  }

                  // Extract capacity from input (look for numbers, including decimals)
                  // Examples: "Domestic 11.8" -> 11.8, "Standard 15" -> 15, "12kg" -> 12, "Custom 12.5kg" -> 12.5
                  const capacityMatch = inputValue.match(/(\d+\.?\d*)/);

                  if (!capacityMatch) {
                    alert('Please include a capacity value in your input (e.g., "Domestic 11.8", "Standard 15", "12kg").');
                    return;
                  }

                  const capacityValue = parseFloat(capacityMatch[1]);

                  // Validate capacity
                  if (isNaN(capacityValue) || capacityValue <= 0) {
                    alert('Please enter a valid capacity (greater than 0).');
                    return;
                  }

                  if (!isValidCylinderCapacity(capacityValue)) {
                    alert('Capacity must be between 0.1 and 100 kg. Please enter a valid capacity.');
                    return;
                  }

                  // Extract type name from input (remove numbers and "kg")
                  // Examples: "Domestic 11.8" -> "Domestic", "Standard 15" -> "Standard", "Custom 12kg" -> "Custom"
                  // IMPORTANT: Normalize to consistent case to ensure "special" and "Special" are treated the same
                  const typeNameMatch = inputValue.match(/^([A-Za-z]+(?:\s+[A-Za-z]+)*)/);
                  const extractedTypeName = typeNameMatch ? typeNameMatch[1].trim() : 'Cylinder';
                  const typeName = normalizeTypeName(extractedTypeName) || 'Cylinder';

                  // Generate enum type dynamically from capacity - fully flexible approach
                  // No hardcoded type mappings - works for any capacity
                  const finalCylinderType = generateCylinderTypeFromCapacity(capacityValue);

                  const capacity = capacityValue;

                  // Validate quantity
                  const qty = typeof quantity === 'number' ? quantity : 0;
                  if (qty < 1 || qty > MAX_BULK_CYLINDER_QUANTITY) {
                    alert(`Quantity must be between 1 and ${MAX_BULK_CYLINDER_QUANTITY}.`);
                    return;
                  }

                  // Codes will be auto-generated by the API based on type name
                  const formData = {
                    // No code field - API will auto-generate unique codes based on typeName
                    typeName: typeName, // Pass type name for code generation
                    cylinderType: finalCylinderType,
                    capacity,
                    currentStatus,
                    location,
                    purchaseDate: purchaseDate || null,
                    purchasePrice: parsedPurchasePrice
                  };

                  console.log('Form data to submit:', formData, 'Quantity:', qty);
                  handleAddCylinder(formData, qty);
                } catch (error) {
                  console.error('Form submission error:', error);
                  alert('Error processing form. Please check the console for details.');
                }
              }}>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Cylinder Type & Capacity <span className="text-red-500">*</span>
                  </label>
                  <Input
                    name="cylinderTypeAndCapacity"
                    type="text"
                    placeholder="e.g., Domestic 11.8, Standard 15, Commercial 45.4, Custom 12, or 12kg"
                    value={cylinderTypeAndCapacity}
                    onChange={(e) => setCylinderTypeAndCapacity(e.target.value)}
                    required
                    className="w-full h-9"
                  />
                  <p className="mt-1 text-xs text-gray-500 leading-tight">
                    Enter cylinder type name and capacity together (e.g., "Domestic 11.8", "Standard 15", "12kg", "Custom 12.5kg")
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Quantity <span className="text-red-500">*</span></label>
                  <Input
                    name="quantity"
                    type="number"
                    placeholder="0"
                    min="1"
                    max={MAX_BULK_CYLINDER_QUANTITY}
                    value={quantity}
                    onChange={(e) => {
                      if (e.target.value === '') {
                        setQuantity('');
                        return;
                      }
                      const value = parseInt(e.target.value, 10);
                      if (!isNaN(value)) {
                        setQuantity(Math.min(MAX_BULK_CYLINDER_QUANTITY, value));
                      }
                    }}
                    required
                    className="w-full h-9"
                  />
                  <p className="mt-1 text-xs text-gray-500 leading-tight">
                    Number of cylinders to add (1-{MAX_BULK_CYLINDER_QUANTITY}). All will share the same type, status, and location.
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Status</label>
                  <CustomSelect
                    options={[
                      { value: 'FULL', label: 'Full' },
                      { value: 'EMPTY', label: 'Empty' }
                    ]}
                    value={newCylinderStatus}
                    onChange={(val) => setNewCylinderStatus(val)}
                    placeholder="Select Status"
                  />
                  <input type="hidden" name="currentStatus" value={newCylinderStatus} />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Location</label>
                  <Input name="location" type="text" placeholder="Warehouse A" required className="h-9" />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Purchase Date</label>
                  <Input name="purchaseDate" type="date" className="h-9" />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Purchase Price <span className="text-red-500">*</span>
                  </label>
                  <Input
                    name="purchasePrice"
                    type="number"
                    placeholder="0"
                    step="1"
                    min="0"
                    required
                    className="h-9"
                  />
                </div>
                <div className="flex justify-end space-x-3 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setShowAddForm(false);
                      setCylinderTypeAndCapacity('');
                      setQuantity('');
                      setNewCylinderStatus('');
                    }}
                    disabled={isAddingCylinder}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={isAddingCylinder}
                    className="min-w-[120px] bg-blue-600 px-6"
                    onClick={(e) => {
                      console.log('Add Cylinder button clicked');
                      // Let the form handle the submission, but also trigger it manually as backup
                      const form = e.currentTarget.closest('form');
                      if (form) {
                        console.log('Found form element, triggering submit');
                        // Don't prevent default, let the form handle it
                      }
                    }}
                  >
                    {isAddingCylinder ? 'Adding...' : 'Add Cylinder'}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Edit Cylinder Modal */}
      {showEditForm && selectedCylinder && session?.user?.role === 'SUPER_ADMIN' && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-md shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Edit Cylinder</h3>
                <p className="text-xs text-gray-500 mt-0.5">Update cylinder details below</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowEditForm(false)} className="h-8 w-8 p-0 rounded-full">
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>
            <div className="p-6">
              <form className="space-y-4" onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                handleUpdateCylinder({
                  currentStatus: formData.get('currentStatus'),
                  location: formData.get('location'),
                  purchaseDate: formData.get('purchaseDate'),
                  purchasePrice: formData.get('purchasePrice'),
                  lastMaintenanceDate: formData.get('lastMaintenanceDate'),
                  nextMaintenanceDate: formData.get('nextMaintenanceDate')
                });
              }}>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Cylinder Type & Capacity
                    <span className="text-xs text-gray-400 font-normal ml-2 lowercase">(e.g. Domestic 11.8)</span>
                  </label>
                  <Input
                    name="cylinderTypeAndCapacity"
                    type="text"
                    placeholder="e.g., Domestic 11.8kg, Standard 15, Special 10kg"
                    value={editTypeAndCapacity}
                    onChange={(e) => setEditTypeAndCapacity(e.target.value)}
                    required
                    className="w-full h-9"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Status</label>
                  <CustomSelect
                    options={[
                      { value: 'FULL', label: 'Full' },
                      { value: 'EMPTY', label: 'Empty' }
                    ]}
                    value={selectedCylinder.currentStatus}
                    onChange={(val) => {
                      setSelectedCylinder({
                        ...selectedCylinder,
                        currentStatus: val
                      });
                    }}
                    placeholder="Select Status"
                  />
                  <input type="hidden" name="currentStatus" value={selectedCylinder.currentStatus} />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Location</label>
                  <Input name="location" type="text" defaultValue={selectedCylinder.location} required className="h-9" />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Purchase Date</label>
                  <Input
                    name="purchaseDate"
                    type="date"
                    defaultValue={selectedCylinder.purchaseDate ? formatLocalDateInput(selectedCylinder.purchaseDate) : ''}
                    className="h-9"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">
                    Purchase Price <span className="text-red-500">*</span>
                  </label>
                  <Input
                    name="purchasePrice"
                    type="number"
                    placeholder="0"
                    step="1"
                    min="0"
                    required
                    defaultValue={selectedCylinder.purchasePrice ?? ''}
                    className="h-9"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Last Maintenance</label>
                  <Input
                    name="lastMaintenanceDate"
                    type="date"
                    defaultValue={selectedCylinder.lastMaintenanceDate ? formatLocalDateInput(selectedCylinder.lastMaintenanceDate) : ''}
                    className="h-9"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Next Maintenance</label>
                  <Input
                    name="nextMaintenanceDate"
                    type="date"
                    defaultValue={selectedCylinder.nextMaintenanceDate ? formatLocalDateInput(selectedCylinder.nextMaintenanceDate) : ''}
                    className="h-9"
                  />
                </div>
                <div className="flex justify-end space-x-3 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setShowEditForm(false);
                      setSelectedCylinder(null);
                      setEditTypeAndCapacity('');
                    }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" className="bg-blue-600 px-6">
                    Update Cylinder
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* View Cylinder Modal */}
      {showViewModal && selectedCylinder && (
        <div className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
          <div className="relative mx-auto p-0 border w-full max-w-md shadow-2xl rounded-xl bg-white animate-in zoom-in-95 duration-200">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center rounded-t-xl">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Cylinder Details</h3>
                <p className="text-xs text-gray-500 mt-0.5">View details for {selectedCylinder.code}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowViewModal(false)} className="h-8 w-8 p-0 rounded-full">
                <span className="sr-only">Close</span>
                <span className="text-xl">×</span>
              </Button>
            </div>
            <div className="p-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Cylinder Code</label>
                  <p className="text-sm text-gray-900 font-semibold">{selectedCylinder.code}</p>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Status</label>
                  <Badge variant={getStatusColor(selectedCylinder.currentStatus) as any} className="font-semibold text-xs py-0 px-2 h-5">
                    {selectedCylinder.currentStatus.replace('_', ' ')}
                  </Badge>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Type</label>
                  <Badge variant="secondary" className="font-semibold text-xs py-0 px-2 h-5">
                    {getTypeDisplayName(selectedCylinder.cylinderType, selectedCylinder.capacity, selectedCylinder.typeName)}
                  </Badge>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Capacity</label>
                  <p className="text-sm text-gray-900 font-medium">{selectedCylinder.capacity} KG</p>
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Location</label>
                  <p className="text-sm text-gray-900 font-medium">{getLocationDisplay(selectedCylinder)}</p>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Purchase Date</label>
                  <p className="text-sm text-gray-900 font-medium">
                    {selectedCylinder.purchaseDate ? new Date(selectedCylinder.purchaseDate).toLocaleDateString() : 'N/A'}
                  </p>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Purchase Price</label>
                  <p className="text-sm text-gray-900 font-medium">
                    {selectedCylinder.purchasePrice ? `PKR ${selectedCylinder.purchasePrice.toLocaleString()}` : 'N/A'}
                  </p>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Last Maintenance</label>
                  <p className="text-sm text-gray-900 font-medium">
                    {selectedCylinder.lastMaintenanceDate ? new Date(selectedCylinder.lastMaintenanceDate).toLocaleDateString() : 'N/A'}
                  </p>
                </div>
                <div className="col-span-1">
                  <label className="block text-xs font-bold uppercase text-gray-500 mb-1">Next Maintenance</label>
                  <p className="text-sm text-gray-900 font-medium">
                    {selectedCylinder.nextMaintenanceDate ? new Date(selectedCylinder.nextMaintenanceDate).toLocaleDateString() : 'N/A'}
                  </p>
                </div>
              </div>
              <div className="flex justify-end space-x-3 mt-6 pt-4 border-t border-gray-100">
                <Button
                  variant="outline"
                  onClick={() => {
                    setShowViewModal(false);
                    setSelectedCylinder(null);
                  }}
                >
                  Close
                </Button>
                <Button
                  onClick={() => {
                    setShowViewModal(false);
                    setShowEditForm(true);
                  }}
                >
                  Edit Cylinder
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
