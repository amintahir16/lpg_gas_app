'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSession, signOut } from 'next-auth/react';
import {
  HomeIcon,
  UsersIcon,
  CubeIcon,
  CurrencyDollarIcon,
  BuildingOfficeIcon,
  BuildingOffice2Icon,
  ChartBarIcon,
  CogIcon,
  Bars3Icon,
  XMarkIcon,
  UserCircleIcon,
  ArrowRightOnRectangleIcon,
  ChevronRightIcon,
  UserGroupIcon,
  EnvelopeIcon,
  ShoppingBagIcon,
  GlobeAltIcon,
  BuildingLibraryIcon,
  FireIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Footer } from '@/components/ui/footer';
import { NotificationBell } from '@/components/ui/notification-bell';
import FlamoraAnimatedLogo from '@/components/ui/FlamoraAnimatedLogo';
import { RegionSwitcher } from '@/components/RegionSwitcher';
import { LayoutAuthSkeleton } from '@/components/skeletons';

import { cn } from '@/lib/utils';

interface NavigationItem {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  roles: string[];
}

const superAdminNavigation: NavigationItem[] = [
  { name: 'Dashboard', href: '/dashboard', icon: HomeIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Customers', href: '/customers', icon: UsersIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Vendors', href: '/vendors', icon: BuildingOfficeIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Inventory', href: '/inventory', icon: CubeIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Loose Gas Sales', href: '/loose-gas', icon: FireIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Financial', href: '/financial', icon: CurrencyDollarIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Team Management', href: '/admin/team', icon: UserGroupIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Regions', href: '/admin/regions', icon: BuildingOffice2Icon, roles: ['SUPER_ADMIN'] },
  { name: 'Reports', href: '/reports', icon: ChartBarIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Website Inquiries', href: '/admin/website-inquiries', icon: EnvelopeIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Shop Catalogue', href: '/admin/shop-items', icon: ShoppingBagIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Public Site & Contact', href: '/admin/site-settings', icon: GlobeAltIcon, roles: ['SUPER_ADMIN'] },
  { name: 'Settings', href: '/settings', icon: CogIcon, roles: ['SUPER_ADMIN'] },
];

const adminNavigation: NavigationItem[] = [
  { name: 'Dashboard', href: '/dashboard', icon: HomeIcon, roles: ['ADMIN'] },
  { name: 'Customers', href: '/customers', icon: UsersIcon, roles: ['ADMIN'] },
  { name: 'Vendors', href: '/vendors', icon: BuildingOfficeIcon, roles: ['ADMIN'] },
  { name: 'Inventory', href: '/inventory', icon: CubeIcon, roles: ['ADMIN'] },
  { name: 'Loose Gas Sales', href: '/loose-gas', icon: FireIcon, roles: ['ADMIN'] },
  { name: 'Expenses', href: '/financial/expenses', icon: CurrencyDollarIcon, roles: ['ADMIN'] },
  { name: 'Salaries', href: '/financial/salaries', icon: UserGroupIcon, roles: ['ADMIN'] },
  { name: 'Wallets & Bank Accounts', href: '/financial/wallets', icon: BuildingLibraryIcon, roles: ['ADMIN'] },
  { name: 'Reports', href: '/reports', icon: ChartBarIcon, roles: ['ADMIN'] },
  { name: 'Website Inquiries', href: '/admin/website-inquiries', icon: EnvelopeIcon, roles: ['ADMIN'] },
  { name: 'Shop Catalogue', href: '/admin/shop-items', icon: ShoppingBagIcon, roles: ['ADMIN'] },
  { name: 'Public Site & Contact', href: '/admin/site-settings', icon: GlobeAltIcon, roles: ['ADMIN'] },
  { name: 'Settings', href: '/settings', icon: CogIcon, roles: ['ADMIN'] },
];

const customerNavigation: NavigationItem[] = [
  { name: 'Dashboard', href: '/customer/dashboard', icon: HomeIcon, roles: ['USER'] },
  { name: 'My Rentals', href: '/customer/rentals', icon: CubeIcon, roles: ['USER'] },
  { name: 'Payments', href: '/customer/payments', icon: CurrencyDollarIcon, roles: ['USER'] },
  { name: 'Support', href: '/customer/support', icon: CogIcon, roles: ['USER'] },
  { name: 'Profile', href: '/customer/profile', icon: UserCircleIcon, roles: ['USER'] },
];

const deliveryGuyNavigation: NavigationItem[] = [
  { name: 'Customers', href: '/customers', icon: UsersIcon, roles: ['DELIVERY_GUY'] },
];

interface DashboardLayoutProps {
  children: React.ReactNode;
}

export default function DashboardLayout({ children }: DashboardLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inquiriesCount, setInquiriesCount] = useState<number>(0);
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, status } = useSession();

  // Redirect to login if not authenticated
  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
    }
  }, [status, router]);

  const userRole = session?.user?.role || 'USER';
  const isCustomer = userRole === 'USER';
  const isAdmin = userRole === 'ADMIN';
  const isSuperAdmin = userRole === 'SUPER_ADMIN';
  const isDeliveryGuy = userRole === 'DELIVERY_GUY';

  // Strict route access: Delivery Guy is exclusively restricted to /customers
  useEffect(() => {
    if (isDeliveryGuy && !pathname.startsWith('/customers') && !pathname.startsWith('/select-region')) {
      router.replace('/customers');
    }
  }, [isDeliveryGuy, pathname, router]);

  // Live inquiry count for staff (super admin & admin)
  useEffect(() => {
    if (!isSuperAdmin && !isAdmin) return;

    let isMounted = true;

    const fetchInquiryCount = async () => {
      try {
        const res = await fetch('/api/admin/website-inquiries/count');
        if (res.ok && isMounted) {
          const data = await res.json();
          setInquiriesCount(data.count ?? 0);
        }
      } catch (err) {
        console.error('Failed to fetch inquiry count:', err);
      }
    };

    fetchInquiryCount();

    const handleInquiryUpdate = (event: Event) => {
      const customEvent = event as CustomEvent<{ count?: number }>;
      if (typeof customEvent.detail?.count === 'number') {
        setInquiriesCount(customEvent.detail.count);
      } else {
        fetchInquiryCount();
      }
    };

    window.addEventListener('website-inquiry-updated', handleInquiryUpdate);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        fetchInquiryCount();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      window.removeEventListener('website-inquiry-updated', handleInquiryUpdate);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isSuperAdmin, isAdmin]);

  // Show layout skeleton while checking authentication
  if (status === 'loading') {
    return <LayoutAuthSkeleton />;
  }

  // Don't render if not authenticated
  if (status === 'unauthenticated') {
    return null;
  }

  let currentNavigation: NavigationItem[];
  if (isCustomer) {
    currentNavigation = customerNavigation;
  } else if (isAdmin) {
    currentNavigation = adminNavigation;
  } else if (isSuperAdmin) {
    currentNavigation = superAdminNavigation;
  } else if (isDeliveryGuy) {
    currentNavigation = deliveryGuyNavigation;
  } else {
    currentNavigation = customerNavigation; // fallback
  }

  const navigationItems = currentNavigation.map((item) => {
    if (item.href === '/admin/website-inquiries' && inquiriesCount > 0) {
      return {
        ...item,
        badge: inquiriesCount > 99 ? '99+' : `${inquiriesCount}`,
      };
    }
    return item;
  });

  const handleLogout = () => {
    signOut({ callbackUrl: '/login' });
  };


  return (
    <div className="min-h-screen min-h-[100dvh] bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50 overflow-x-hidden">
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-gray-600 bg-opacity-75 lg:hidden backdrop-blur-sm"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <div className={cn(
        "fixed inset-y-0 left-0 z-50 w-64 bg-white/95 backdrop-blur-sm shadow-xl transform transition-transform duration-300 ease-in-out lg:translate-x-0 border-r border-gray-200",
        "flex flex-col h-screen h-[100dvh]",
        sidebarOpen ? 'translate-x-0' : '-translate-x-full'
      )}>
        {/* Sidebar Header */}
        <div className="flex h-16 items-center justify-between px-6 border-b border-gray-200 bg-white/80 flex-shrink-0">
          <div className="flex items-center pt-2">
            <FlamoraAnimatedLogo className="w-32" hideBadge />
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-gray-500 hover:text-gray-700"
          >
            <XMarkIcon className="w-5 h-5" />
          </Button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 mt-6 px-4 overflow-y-auto">
          <div className="space-y-1 pb-4">
            {navigationItems.map((item) => {
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  prefetch={false}
                  className={cn(
                    "group flex items-center px-3 py-3 text-sm font-medium rounded-lg transition-all duration-200",
                    isActive
                      ? "bg-gradient-to-r from-blue-50 to-indigo-50 text-blue-700 border-r-2 border-blue-600 shadow-sm"
                      : "text-gray-700 hover:bg-gray-50 hover:text-gray-900"
                  )}
                  onClick={() => setSidebarOpen(false)}
                >
                  <item.icon className={cn(
                    "mr-3 h-5 w-5 flex-shrink-0",
                    isActive ? "text-blue-600" : "text-gray-500 group-hover:text-gray-600"
                  )} />
                  {item.name}
                  {item.badge && (
                    <Badge
                      variant={item.href === '/admin/website-inquiries' ? 'destructive' : 'secondary'}
                      className={cn(
                        "ml-auto",
                        item.href === '/admin/website-inquiries' && "bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold px-2 py-0.5 rounded-full border-none shadow-sm"
                      )}
                    >
                      {item.badge}
                    </Badge>
                  )}
                </Link>
              );
            })}
          </div>
        </nav>

        {/* User Profile Section */}
        <div
          className="flex-shrink-0 p-4 border-t border-gray-200 bg-white/80 backdrop-blur-sm"
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-10 h-10 bg-gradient-to-br from-blue-600 to-indigo-700 rounded-full flex items-center justify-center shadow-sm flex-shrink-0">
              <span className="text-white text-sm font-semibold">
                {session?.user?.name?.charAt(0) || 'U'}
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-gray-900 truncate">
                {session?.user?.name || 'User'}
              </p>
              <p className="text-xs text-gray-500 truncate capitalize font-medium">
                {userRole.toLowerCase()}
              </p>
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              <Link
                href="/"
                prefetch={false}
                className="text-xs text-blue-600 hover:text-blue-800 font-medium px-1.5"
              >
                Landing
              </Link>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleLogout}
                className="text-gray-500 hover:text-gray-700 hover:bg-gray-100 h-8 w-8"
                title="Logout"
              >
                <ArrowRightOnRectangleIcon className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="lg:pl-64 flex flex-col min-h-screen min-h-[100dvh]">
        {/* Top Navigation Bar */}
        <div className="sticky top-0 z-[35] flex h-16 items-center justify-between gap-2 px-3 sm:px-4 bg-white/95 backdrop-blur-sm shadow-sm border-b border-gray-200">
          <div className="flex items-center min-w-0 flex-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden text-gray-500 hover:text-gray-700 flex-shrink-0"
            >
              <Bars3Icon className="w-5 h-5" />
            </Button>
            <h2 className="ml-2 sm:ml-4 text-base sm:text-lg font-semibold text-gray-900 lg:hidden truncate">
              {currentNavigation.find(item => item.href === pathname)?.name || 'Dashboard'}
            </h2>
            <Link
              href="/"
              prefetch={false}
              className="hidden sm:inline-block ml-4 text-sm text-blue-600 hover:text-blue-800 lg:hidden flex-shrink-0"
            >
              ← Landing
            </Link>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 lg:gap-4 flex-shrink-0">
            {/* Active branch indicator / switcher */}
            <RegionSwitcher />

            {/* Notifications */}
            <NotificationBell />

            {/* Simple Notifications Dropdown */}
            {/* This section is no longer needed as NotificationBell handles its own state */}
            {/* Keeping it for now, but it will not show notifications */}
            {/* {showNotifications && (
              <div className="absolute right-0 mt-2 w-80 bg-white rounded-lg shadow-lg border border-gray-200 z-50">
                <div className="p-4 border-b border-gray-200">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-gray-900">Notifications</h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleMarkAllRead}
                      className="text-sm text-blue-600 hover:text-blue-800"
                    >
                      Mark all read
                    </Button>
                  </div>
                </div>
                <div className="max-h-96 overflow-y-auto">
                  {notificationData.length > 0 ? (
                    <div className="divide-y divide-gray-100">
                      {notificationData.map((notification) => (
                        <div key={notification.id} className="p-4 hover:bg-gray-50">
                          <div className="flex items-start space-x-3">
                            <div className="flex-shrink-0">
                              <div className="w-2 h-2 rounded-full mt-2 bg-blue-600"></div>
                            </div>
                            <div className="flex-1">
                              <p className="text-sm font-medium text-gray-900">{notification.title}</p>
                              <p className="text-sm text-gray-600">{notification.message}</p>
                              <p className="text-xs text-gray-400 mt-1">
                                {new Date(notification.createdAt).toLocaleTimeString()}
                              </p>
                            </div>
                            {!notification.isRead && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  void markAsRead(notification.id).catch((error) => {
                                    console.error('Failed to mark notification as read:', error);
                                  });
                                }}
                                className="text-xs text-blue-600 hover:text-blue-800"
                              >
                                Mark read
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-8 text-center">
                      <BellIcon className="w-12 h-12 text-gray-300 mx-auto mb-4" />
                      <p className="text-gray-500">No notifications yet</p>
                      <p className="text-sm text-gray-400 mt-1">Click Test to create one!</p>
                    </div>
                  )}
                </div>
                <div className="p-4 border-t border-gray-200">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => setShowNotifications(false)}
                  >
                    Close
                  </Button>
                </div>
              </div>
            )} */}



            {/* User Menu */}
            <div className="hidden lg:flex items-center space-x-4">
              <Link
                href="/"
                prefetch={false}
                className="group inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-blue-600 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 rounded-lg transition-all duration-300 hover:shadow-md"
              >
                <span>Landing Page</span>
                <ChevronRightIcon className="w-4 h-4 group-hover:translate-x-1 transition-transform duration-300" />
              </Link>
              <span className="text-sm font-medium text-gray-700">
                Welcome, {session?.user?.name}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={handleLogout}
                className="font-medium border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300 hover:text-red-700 transition-all duration-300"
              >
                Logout
              </Button>
            </div>
          </div>
        </div>

        {/* Page Content */}
        <main className="flex-1 p-3 sm:p-4 lg:p-6 min-w-0">
          {children}
        </main>

        {/* Footer */}
        <Footer />
      </div>
    </div>
  );
}
