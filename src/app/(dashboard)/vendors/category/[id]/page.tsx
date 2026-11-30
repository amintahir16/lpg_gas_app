"use client";

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  PlusIcon,
  ArrowLeftIcon,
  MagnifyingGlassIcon,
  BuildingOfficeIcon,
  PhoneIcon,
  MapPinIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';

interface Vendor {
  id: string;
  vendorCode: string;
  name: string;
  companyName?: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  totalPurchases: number;
  totalPaid: number;
  totalDiscounts?: number;
  totalBalance: number;
  createdAt: string;
}

interface Category {
  id: string;
  name: string;
  description?: string;
}

export default function CategoryVendorsPage() {
  const params = useParams();
  const router = useRouter();
  const { data: session } = useSession();
  const categoryId = params?.id as string;

  const [category, setCategory] = useState<Category | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [filteredVendors, setFilteredVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [deletingVendor, setDeletingVendor] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmationName, setDeleteConfirmationName] = useState('');

  // Form state
  const [formData, setFormData] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    address: ''
  });

  useEffect(() => {
    fetchCategory();
    fetchVendors();
  }, [categoryId]);

  useEffect(() => {
    const filtered = vendors.filter(vendor =>
      (vendor.name?.toLowerCase().includes(searchTerm.toLowerCase())) ||
      vendor.vendorCode.toLowerCase().includes(searchTerm.toLowerCase()) ||
      vendor.contactPerson?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      vendor.companyName?.toLowerCase().includes(searchTerm.toLowerCase())
    );
    setFilteredVendors(filtered);
  }, [searchTerm, vendors]);

  const fetchCategory = async () => {
    try {
      const response = await fetch('/api/vendor-categories');
      if (!response.ok) throw new Error('Failed to fetch category');
      const data = await response.json();
      const cat = data.categories.find((c: Category) => c.id === categoryId);
      if (!cat) {
        // Categories are region-scoped: this id belongs to another region
        // (e.g. stale URL from history after a branch switch). Send the user
        // to the vendors hub so they see the active region's own categories.
        router.replace('/vendors');
        return;
      }
      setCategory(cat);
    } catch (error) {
      console.error('Error fetching category:', error);
    }
  };

  const fetchVendors = async () => {
    try {
      const response = await fetch(`/api/vendors?categoryId=${categoryId}`);
      if (!response.ok) {
        const errorData = await response.json();
        console.error('API Error:', errorData);
        throw new Error(errorData.error || 'Failed to fetch vendors');
      }
      const data = await response.json();
      console.log('Vendors fetched:', data);
      setVendors(data.vendors || []);
      setFilteredVendors(data.vendors || []);
    } catch (error) {
      console.error('Error fetching vendors:', error);
      alert('Error loading vendors. Please check console and ensure you are logged in.');
    } finally {
      setLoading(false);
    }
  };

  const handleAddVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim()) return;

    try {
      const response = await fetch('/api/vendors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          categoryId
        })
      });

      if (!response.ok) {
        const error = await response.json();
        alert(error.error || 'Failed to create vendor');
        return;
      }

      setFormData({
        name: '',
        contactPerson: '',
        phone: '',
        email: '',
        address: ''
      });
      setShowAddForm(false);
      fetchVendors();
    } catch (error) {
      console.error('Error creating vendor:', error);
      alert('Failed to create vendor');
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

  const handleDeleteVendor = async (vendorId: string) => {
    // Get the vendor to match name (using same logic as card display)
    const vendor = vendors.find(v => v.id === vendorId);
    const vendorName = vendor?.name || vendor?.companyName || 'Unnamed Vendor';

    // Validate that the confirmation name matches
    if (deleteConfirmationName.trim() !== vendorName.trim()) {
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
      setDeletingVendor(null);
      setShowDeleteConfirm(false);
      fetchVendors();
    } catch (error) {
      console.error('Error deleting vendor:', error);
      alert('Failed to delete vendor');
    }
  };

  const confirmDeleteVendor = (vendorId: string) => {
    setDeletingVendor(vendorId);
    setDeleteConfirmationName('');
    setShowDeleteConfirm(true);
  };

  const cancelDeleteVendor = () => {
    setDeletingVendor(null);
    setDeleteConfirmationName('');
    setShowDeleteConfirm(false);
  };

  if (loading) {
    return (
      <div className="p-6">
        <div className="flex justify-center items-center h-64">
          <div className="text-lg">Loading vendors...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6">
        <Link href="/vendors" aria-label="Back" className="inline-flex mb-4">
          <Button variant="outline" size="sm" className="flex items-center justify-center h-9 w-9 p-0 shrink-0">
            <ArrowLeftIcon className="w-4 h-4" />
          </Button>
        </Link>
        <h1 className="text-3xl font-bold text-gray-900 mb-2">
          {category?.name || 'Vendors'}
        </h1>
        {category?.description && (
          <p className="text-gray-600">{category.description}</p>
        )}
      </div>

      {/* Actions Bar */}
      <div className="mb-6 flex flex-col sm:flex-row gap-4 justify-between">
        <div className="relative flex-1 max-w-md">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
          <Input
            type="text"
            placeholder="Search vendors..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10 h-9 text-sm"
          />
        </div>
        <Button
          onClick={() => setShowAddForm(!showAddForm)}
          size="sm"
          className="flex items-center gap-2 h-9 text-sm"
        >
          <PlusIcon className="w-4 h-4" />
          Add New Vendor
        </Button>
      </div>

      {/* Add Vendor Form */}
      {showAddForm && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Add New Vendor</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAddVendor} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Vendor Name *
                  </label>
                  <Input
                    value={formData.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormData({ ...formData, name: val.charAt(0).toUpperCase() + val.slice(1) });
                    }}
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
                    value={formData.contactPerson}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormData({ ...formData, contactPerson: val.charAt(0).toUpperCase() + val.slice(1) });
                    }}
                    placeholder="Contact person name"
                    className="h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Phone
                  </label>
                  <Input
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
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
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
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
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  placeholder="Full address"
                  className="h-9 text-sm"
                />
              </div>
              <div className="flex gap-3">
                <Button type="submit" size="sm" className="h-9">Create Vendor</Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    setShowAddForm(false);
                    setFormData({
                      name: '',
                      contactPerson: '',
                      phone: '',
                      email: '',
                      address: ''
                    });
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Vendors List */}
      {filteredVendors.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <BuildingOfficeIcon className="w-16 h-16 mx-auto text-gray-400 mb-4" />
            <h3 className="text-lg font-medium text-gray-900 mb-2">
              {searchTerm ? 'No vendors found' : 'No vendors yet'}
            </h3>
            <p className="text-gray-500 mb-4">
              {searchTerm
                ? 'Try adjusting your search terms'
                : 'Get started by adding your first vendor in this category'}
            </p>
            {!searchTerm && (
              <Button onClick={() => setShowAddForm(true)} size="sm" className="h-9 text-sm">
                <PlusIcon className="w-4 h-4 mr-2" />
                Add First Vendor
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {filteredVendors.map((vendor) => (
            <Link
              key={vendor.id}
              href={`/vendors/${vendor.id}`}
              className="block h-full"
            >
              <Card className="hover:shadow-lg transition-all duration-200 h-full cursor-pointer group hover:border-blue-300 border-2 border-transparent">
                <CardContent className="p-4">
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex-1">
                      <h3 className="text-base font-semibold text-gray-900 mb-0.5 group-hover:text-blue-600 transition-colors line-clamp-1">
                        {vendor.name || vendor.companyName || 'Unnamed Vendor'}
                      </h3>
                      <p className="text-xs text-gray-500 font-medium">{vendor.vendorCode}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {vendor.totalBalance > 0 && (
                        <span className="px-2 py-0.5 bg-red-100 text-red-700 text-[10px] font-bold uppercase tracking-wider rounded-md">
                          Debt
                        </span>
                      )}
                      {session?.user?.role === 'SUPER_ADMIN' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            confirmDeleteVendor(vendor.id);
                          }}
                          className="h-8 w-8 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {(vendor.contactPerson || vendor.phone || vendor.address) && (
                    <div className="space-y-1 mb-3 text-xs text-gray-600">
                      {vendor.contactPerson && (
                        <div className="flex items-center gap-2">
                          <BuildingOfficeIcon className="w-3.5 h-3.5 text-gray-400" />
                          <span className="line-clamp-1">{vendor.contactPerson}</span>
                        </div>
                      )}
                      {vendor.phone && (
                        <div className="flex items-center gap-2">
                          <PhoneIcon className="w-3.5 h-3.5 text-gray-400" />
                          <span>{vendor.phone}</span>
                        </div>
                      )}
                      {vendor.address && (
                        <div className="flex items-center gap-2">
                          <MapPinIcon className="w-3.5 h-3.5 text-gray-400" />
                          <span className="line-clamp-1">{vendor.address}</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100">
                    <div>
                      <div className="text-[10px] text-gray-500 font-medium uppercase tracking-tight mb-0.5">Purchases</div>
                      <div className="text-sm font-bold text-gray-900">
                        {formatCurrency(vendor.totalPurchases)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-gray-500 font-medium uppercase tracking-tight mb-0.5">Paid</div>
                      <div className="text-sm font-bold text-green-600">
                        {formatCurrency(vendor.totalPaid)}
                      </div>
                      {(vendor.totalDiscounts || 0) > 0 && (
                        <div className="text-[10px] text-emerald-700 font-medium">
                          + {formatCurrency(vendor.totalDiscounts || 0)} disc.
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-[10px] text-gray-500 font-medium uppercase tracking-tight mb-0.5">Balance</div>
                      <div className={`text-sm font-bold ${vendor.totalBalance > 0 ? 'text-red-600' : 'text-gray-900'}`}>
                        {vendor.totalBalance > 0 ? '-' : ''}{formatCurrency(Math.abs(vendor.totalBalance))}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {showDeleteConfirm && deletingVendor && (() => {
        const vendorToDelete = vendors.find(v => v.id === deletingVendor);
        if (!vendorToDelete) return null;
        // Use same logic as card display
        const vendorName = vendorToDelete.name || vendorToDelete.companyName || 'Unnamed Vendor';

        return (
          <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50 flex items-center justify-center p-4">
            <div className="relative mx-auto p-6 border border-gray-100 w-full max-w-md shadow-2xl rounded-xl bg-white animate-in fade-in zoom-in-95 duration-150">
              <div>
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
                  <div className="mb-4 text-left">
                    <p className="text-xs font-medium text-gray-700 mb-1.5">
                      To confirm, please type <span className="font-bold text-gray-900 font-mono bg-gray-100 px-1 py-0.5 rounded select-all">"{vendorName}"</span> to proceed:
                    </p>
                    <Input
                      type="text"
                      value={deleteConfirmationName}
                      onChange={(e) => setDeleteConfirmationName(e.target.value)}
                      placeholder="Enter vendor name"
                      className="w-full h-9 text-sm"
                      autoFocus
                    />
                    {deleteConfirmationName.trim() !== '' &&
                      deleteConfirmationName.trim() !== vendorName.trim() && (
                        <p className="mt-1.5 text-xs text-red-600">
                          The name does not match. Please type the exact vendor name.
                        </p>
                      )}
                  </div>
                  <div className="flex justify-center space-x-3 pt-2 border-t border-gray-100">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-9 px-4 text-xs font-medium"
                      onClick={cancelDeleteVendor}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      className="h-9 px-4 text-xs font-medium shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => handleDeleteVendor(deletingVendor)}
                      disabled={deleteConfirmationName.trim() !== vendorName.trim()}
                    >
                      Delete Vendor
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

