'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { signIn, useSession } from 'next-auth/react';
import FlamoraAnimatedLogo from '@/components/ui/FlamoraAnimatedLogo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  EyeIcon,
  EyeSlashIcon,
  CubeIcon,
  ExclamationCircleIcon,
  CheckCircleIcon,
  ShieldCheckIcon,
  ArrowLeftIcon
} from '@heroicons/react/24/outline';
import { openLegalModal } from '@/components/legal/LegalModal';

const SAVED_ANDROID_LOGIN_KEY = 'flamora-android-saved-login';

type SavedLogin = { email: string; password: string };

function isAndroidApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as Window & {
    Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
  }).Capacitor;
  return Boolean(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android');
}

function readSavedAndroidLogin(): SavedLogin | null {
  try {
    const raw = localStorage.getItem(SAVED_ANDROID_LOGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedLogin>;
    if (typeof parsed.email !== 'string' || typeof parsed.password !== 'string') return null;
    if (!parsed.email || !parsed.password) return null;
    return { email: parsed.email, password: parsed.password };
  } catch {
    return null;
  }
}

function rememberAndroidLogin(email: string, password: string, androidApp: boolean) {
  if (!androidApp || !email || !password) return;
  localStorage.setItem(SAVED_ANDROID_LOGIN_KEY, JSON.stringify({ email, password }));
}

function LoginForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, status } = useSession();
  const androidAppRef = useRef(isAndroidApp());

  /** Default landing for staff accounts: branch picker first; dashboards/customers still use ?callbackUrl= */
  const defaultLanding = session?.user?.role === 'DELIVERY_GUY' ? '/select-region?callbackUrl=/customers' : '/select-region';
  const callbackUrl = searchParams.get('callbackUrl') || defaultLanding;

  // The Android app WebView does not keep typed credentials after the session ends.
  useEffect(() => {
    let active = true;
    const applySaved = () => {
      if (!active || !isAndroidApp()) return;
      const saved = readSavedAndroidLogin();
      if (!saved) return;
      setEmail(saved.email);
      setPassword(saved.password);
    };
    applySaved();
    import('@capacitor/core')
      .then(({ Capacitor }) => {
        if (!active || !Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
        androidAppRef.current = true;
        const saved = readSavedAndroidLogin();
        if (!saved) return;
        setEmail(saved.email);
        setPassword(saved.password);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Handle redirect when session is available
  useEffect(() => {
    if (status === 'authenticated' && session) {
      const explicitCallback = searchParams.get('callbackUrl');
      if (explicitCallback) {
        router.push(explicitCallback);
      } else if (session.user?.role === 'DELIVERY_GUY') {
        router.push('/customers');
      } else {
        router.push('/select-region');
      }
    }
  }, [session, status, router, searchParams]);

  // Show loading while checking session
  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600 font-medium">Loading...</p>
        </div>
      </div>
    );
  }

  // Don't render login form if already authenticated
  if (status === 'authenticated') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600 font-medium">Redirecting...</p>
        </div>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');
    setSuccess('');

    try {
      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      });

      if (result?.error) {
        setError('Invalid email or password. Please try again.');
        setIsLoading(false);
      } else {
        rememberAndroidLogin(email, password, isAndroidApp() || androidAppRef.current);
        setSuccess('Login successful! Redirecting...');
        setTimeout(async () => {
          try {
            const sessionRes = await fetch('/api/auth/session');
            const sessionData = await sessionRes.json();
            const role = sessionData?.user?.role;
            const explicitCallback = searchParams.get('callbackUrl');
            if (explicitCallback) {
              router.push(explicitCallback);
            } else if (role === 'DELIVERY_GUY') {
              router.push('/customers');
            } else {
              router.push('/select-region');
            }
          } catch {
            router.push(searchParams.get('callbackUrl') || '/select-region');
          }
        }, 500);
      }
    } catch (error) {
      setError('An error occurred during login. Please try again.');
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md w-full space-y-4">
        {/* Header */}
        <div className="text-center">
          <div className="flex justify-center mb-2 pl-4">
            <FlamoraAnimatedLogo className="w-72 sm:w-80" />
          </div>
        </div>

        {/* Login Card */}
        <Card className="shadow-xl border-0 bg-white/80 backdrop-blur-sm">
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl text-center font-bold text-gray-900">
              Welcome Back
            </CardTitle>
            <CardDescription className="text-center text-gray-600 pt-2">
              Enter your credentials to access your Flamora LPG Business account
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-6" onSubmit={handleSubmit}>
              {/* Error/Success Messages */}
              {error && (
                <div className="flex items-center space-x-3 p-4 bg-red-50 border border-red-200 rounded-lg">
                  <ExclamationCircleIcon className="w-5 h-5 text-red-600 flex-shrink-0" />
                  <p className="text-sm font-medium text-red-700">{error}</p>
                </div>
              )}

              {success && (
                <div className="flex items-center space-x-3 p-4 bg-green-50 border border-green-200 rounded-lg">
                  <CheckCircleIcon className="w-5 h-5 text-green-600 flex-shrink-0" />
                  <p className="text-sm font-medium text-green-700">{success}</p>
                </div>
              )}

              {/* Email Field */}
              <div className="space-y-2">
                <label htmlFor="email" className="text-sm font-semibold text-gray-700">
                  Email Address
                </label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="Enter your email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="text-gray-900 placeholder:text-gray-500"
                />
              </div>

              {/* Password Field */}
              <div className="space-y-2">
                <label htmlFor="password" className="text-sm font-semibold text-gray-700">
                  Password
                </label>
                <div className="relative">
                  <Input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pr-10 text-gray-900 placeholder:text-gray-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-500 hover:text-gray-700 transition-colors"
                  >
                    {showPassword ? (
                      <EyeSlashIcon className="h-5 w-5" />
                    ) : (
                      <EyeIcon className="h-5 w-5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Submit Button */}
              <Button
                type="submit"
                className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-semibold shadow-lg"
                disabled={isLoading}
              >
                {isLoading ? (
                  <div className="flex items-center space-x-2">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                    <span>Signing in...</span>
                  </div>
                ) : (
                  'Sign In'
                )}
              </Button>

              {/* Links */}
              <div className="text-center space-y-3 pt-2">
                <Link href="/" aria-label="Back">
                  <Button variant="outline" size="sm" className="flex items-center justify-center h-9 w-9 p-0 mx-auto">
                    <ArrowLeftIcon className="w-4 h-4" />
                  </Button>
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Footer */}
        <div className="text-center">
          <p className="text-xs text-gray-500">
            By signing in, you agree to our{' '}
            <Link
              href="/terms"
              onClick={(e) => {
                e.preventDefault();
                openLegalModal('terms');
              }}
              className="text-blue-600 hover:text-blue-700 font-medium underline-offset-2 hover:underline"
            >
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                openLegalModal('privacy');
              }}
              className="text-blue-600 hover:text-blue-700 font-medium underline-offset-2 hover:underline"
            >
              Privacy Policy
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50 to-indigo-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
          <p className="mt-4 text-gray-600 font-medium">Loading...</p>
        </div>
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
} 