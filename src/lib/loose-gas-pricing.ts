import { prisma } from '@/lib/db';
import { regionScopedWhere } from '@/lib/region';
import { getOrCreateB2cAllHomesCategory } from '@/lib/margin-categories';
import { formatPaymentMethodLabel } from '@/lib/transaction-activity-summary';
import { combineLocalDateAndTime } from '@/lib/financial-period';

export interface LooseGasPricingResult {
  sellPricePerKg: number;
  costPerKg: number;
  plantPrice118kg: number;
  costBase118kg: number;
  marginPerKg: number;
  categoryName: string;
  costSource: 'LAST_GAS_PURCHASE' | 'PLANT_PRICE_FALLBACK';
  purchaseDate: string | null;
  invoiceNumber: string | null;
  hasPlantPrice: boolean;
}

function isMissingLooseGasRelation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  if (code === 'P2021' || code === 'P2010') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /does not exist in the current database/i.test(message);
}

/** Run a LooseGasSale query safely; returns fallback if table is not migrated yet. */
export async function safeLooseGasQuery<T>(
  label: string,
  query: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (isMissingLooseGasRelation(error)) {
      console.warn(`[loose-gas] ${label} skipped — table missing in database. Run prisma migrate deploy.`);
      return fallback;
    }
    throw error;
  }
}

export function formatLooseGasKg(kg: number): string {
  const n = Number(kg || 0);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Parse loose-gas `date` and `time` inputs safely across both UTC servers (e.g. Vercel)
 * and local PKT servers without shifting calendar dates after midnight.
 *
 * - `txDate` follows the same UTC-midnight calendar convention as B2B/B2C (`YYYY-MM-DDT00:00:00.000Z`)
 *   when a `YYYY-MM-DD` date string is given.
 * - `txTime` preserves the exact client ISO timestamp instant (or combines `date` + `HH:MM`).
 */
export function parseLooseGasDateAndTime(
  dateInput: unknown,
  timeInput: unknown,
): { txDate: Date; txTime: Date } | null {
  const dateStr = typeof dateInput === 'string' ? dateInput.trim() : '';
  const timeStr = typeof timeInput === 'string' ? timeInput.trim() : '';

  let txDate: Date;
  let txTime: Date;

  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const parsedDate = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(parsedDate.getTime()) || !parsedDate.toISOString().startsWith(dateStr)) {
      return null;
    }
    txDate = parsedDate;

    if (timeStr && (timeStr.includes('T') || timeStr.includes(' '))) {
      txTime = new Date(timeStr);
    } else if (/^\d{1,2}:\d{2}/.test(timeStr)) {
      txTime = combineLocalDateAndTime(dateStr, timeStr);
    } else {
      txTime = combineLocalDateAndTime(dateStr, undefined);
    }
  } else {
    if (timeStr && (timeStr.includes('T') || timeStr.includes(' '))) {
      txTime = new Date(timeStr);
    } else if (dateStr) {
      txTime = new Date(dateStr);
    } else {
      txTime = new Date();
    }
    txDate = new Date(txTime.getTime());
  }

  if (Number.isNaN(txDate.getTime()) || Number.isNaN(txTime.getTime())) {
    return null;
  }
  return { txDate, txTime };
}

/**
 * Mirrors B2C pricing (`/api/pricing/calculate`):
 * - Default sell price/kg = today's/latest DailyPlantPrice / 11.8 + B2C All Homes marginPerKg.
 * - Cost/kg = latest active GAS_PURCHASE basePricePer11_8kg / 11.8 (falling back to plantPrice118kg / 11.8).
 */
export async function resolveLooseGasPricing(
  regionId: string | null | undefined,
): Promise<LooseGasPricingResult> {
  const regionScope = regionScopedWhere(regionId);
  const category = await getOrCreateB2cAllHomesCategory();
  const marginPerKg = Number(category.marginPerKg || 0);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let plantPrice = await prisma.dailyPlantPrice.findFirst({
    where: { date: today, ...regionScope },
  });
  if (!plantPrice) {
    plantPrice = await prisma.dailyPlantPrice.findFirst({
      where: regionScope,
      orderBy: { date: 'desc' },
    });
  }
  if (!plantPrice && regionId) {
    plantPrice = await prisma.dailyPlantPrice.findFirst({
      where: { date: today, regionId: null },
    });
    if (!plantPrice) {
      plantPrice = await prisma.dailyPlantPrice.findFirst({
        where: { regionId: null },
        orderBy: { date: 'desc' },
      });
    }
  }

  const plantPrice118kg = plantPrice ? parseFloat(plantPrice.plantPrice118kg.toString()) : 0;
  const plantPricePerKg = plantPrice118kg > 0 ? plantPrice118kg / 11.8 : 0;
  const sellPricePerKg =
    plantPrice118kg > 0 ? Math.round((plantPricePerKg + marginPerKg) * 100) / 100 : 0;

  let latestGasPurchase = await prisma.vendorPurchaseBatch.findFirst({
    where: {
      category: 'GAS_PURCHASE',
      status: 'ACTIVE',
      undoneAt: null,
      basePricePer11_8kg: { gt: 0 },
      ...regionScope,
    },
    orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
    select: {
      basePricePer11_8kg: true,
      purchaseDate: true,
      invoiceNumber: true,
    },
  });

  if (!latestGasPurchase && regionId) {
    latestGasPurchase = await prisma.vendorPurchaseBatch.findFirst({
      where: {
        category: 'GAS_PURCHASE',
        status: 'ACTIVE',
        undoneAt: null,
        basePricePer11_8kg: { gt: 0 },
        regionId: null,
      },
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
      select: {
        basePricePer11_8kg: true,
        purchaseDate: true,
        invoiceNumber: true,
      },
    });
  }

  const lastGasPurchaseBase118kg =
    latestGasPurchase?.basePricePer11_8kg != null
      ? parseFloat(latestGasPurchase.basePricePer11_8kg.toString())
      : null;
  const hasGasPurchaseBase =
    lastGasPurchaseBase118kg !== null && lastGasPurchaseBase118kg > 0;
  const effectiveCostBase118kg = hasGasPurchaseBase
    ? lastGasPurchaseBase118kg
    : plantPrice118kg;
  const costPerKg =
    effectiveCostBase118kg > 0
      ? Math.round((effectiveCostBase118kg / 11.8) * 100) / 100
      : 0;

  return {
    sellPricePerKg,
    costPerKg,
    plantPrice118kg,
    costBase118kg: effectiveCostBase118kg,
    marginPerKg,
    categoryName: category.name,
    costSource: hasGasPurchaseBase ? 'LAST_GAS_PURCHASE' : 'PLANT_PRICE_FALLBACK',
    purchaseDate: latestGasPurchase?.purchaseDate ? latestGasPurchase.purchaseDate.toISOString() : null,
    invoiceNumber: latestGasPurchase?.invoiceNumber ?? null,
    hasPlantPrice: plantPrice118kg > 0,
  };
}

export function formatLooseGasActivityDetails(input: {
  action: 'CREATED' | 'UPDATED' | 'VOIDED';
  billSno: string;
  customerName?: string | null;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharges?: number;
  totalAmount: number;
  paymentMethod?: string | null;
  previous?: {
    quantityKg: number;
    pricePerKg: number;
    deliveryCharges?: number;
    totalAmount: number;
    paymentMethod?: string | null;
    customerName?: string | null;
  };
  voidReason?: string | null;
}): string {
  const customer = input.customerName?.trim() || 'Walk-in Customer';
  const kgLabel = `${formatLooseGasKg(input.quantityKg)}kg`;
  const rateLabel = `Rs ${Math.round(input.pricePerKg).toLocaleString()}/kg`;
  const deliveryAmount = Number(input.deliveryCharges || 0);
  const deliveryPart = deliveryAmount > 0 ? [`Delivery: Rs ${Math.round(deliveryAmount).toLocaleString()}`] : [];
  const totalLabel = `Rs ${Math.round(input.totalAmount).toLocaleString()}`;
  const methodLabel = formatPaymentMethodLabel(input.paymentMethod);

  if (input.action === 'VOIDED') {
    return [
      'Voided Loose Gas Sale',
      `Customer: ${customer}`,
      `Bill #: ${input.billSno}`,
      `Qty: ${kgLabel} @ ${rateLabel}`,
      ...deliveryPart,
      `Total: ${totalLabel}`,
      ...(methodLabel ? [`Method: ${methodLabel}`] : []),
      ...(input.voidReason?.trim() ? [`Reason: ${input.voidReason.trim()}`] : []),
    ].join(' • ');
  }

  if (input.action === 'UPDATED' && input.previous) {
    const prevKg = `${formatLooseGasKg(input.previous.quantityKg)}kg`;
    const prevTotal = `Rs ${Math.round(input.previous.totalAmount).toLocaleString()}`;
    return [
      'Updated Loose Gas Sale',
      `Customer: ${customer}`,
      `Bill #: ${input.billSno}`,
      `From: ${prevKg} (${prevTotal}) → To: ${kgLabel} @ ${rateLabel} (${totalLabel})`,
      ...deliveryPart,
      ...(methodLabel ? [`Method: ${methodLabel}`] : []),
    ].join(' • ');
  }

  return [
    'Loose Gas Sale',
    `Customer: ${customer}`,
    `Bill #: ${input.billSno}`,
    `Sold: ${kgLabel} @ ${rateLabel}`,
    ...deliveryPart,
    `Total: ${totalLabel}`,
    ...(methodLabel ? [`Method: ${methodLabel}`] : []),
  ].join(' • ');
}

