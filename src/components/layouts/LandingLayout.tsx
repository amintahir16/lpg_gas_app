'use client';

import { usePathname } from 'next/navigation';
import Navbar from './Navbar';
import Footer from './Footer';
import { PublicSiteSettingsProvider } from '@/components/providers/PublicSiteSettingsProvider';

export default function LandingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  
  // Check if the current route is an admin/authenticated route
  const isAdminRoute = pathname?.startsWith('/dashboard') ||
                     pathname?.startsWith('/settings') ||
                     pathname?.startsWith('/admin') ||
                     pathname?.startsWith('/api') ||
                     pathname?.startsWith('/auth') ||
                     pathname?.startsWith('/vendor') ||
                     pathname?.startsWith('/customer') ||
                     pathname?.startsWith('/customers') ||
                     pathname?.startsWith('/loose-gas') ||
                     pathname?.startsWith('/inventory') ||
                     pathname?.startsWith('/financial') ||
                     pathname?.startsWith('/vendors') ||
                     pathname?.startsWith('/reports') ||
                     pathname?.startsWith('/test-notifications') ||
                     pathname?.startsWith('/login') ||
                     pathname?.startsWith('/register') ||
                     pathname?.startsWith('/select-region');

  // Only show Navbar and Footer for landing pages (public routes)
  if (isAdminRoute) {
    return <>{children}</>;
  }

  return (
    <PublicSiteSettingsProvider>
      <div className="public-site">
        <Navbar />
        <main className="relative w-full max-w-[100vw] overflow-x-hidden">{children}</main>
        <Footer />
      </div>
    </PublicSiteSettingsProvider>
  );
} 