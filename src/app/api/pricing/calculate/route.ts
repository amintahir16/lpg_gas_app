import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import {
  ensureB2cCustomerAllHomes,
  getOrCreateB2cAllHomesCategory,
} from '@/lib/margin-categories';

/**
 * Price Calculation Logic:
 * 1. Get customer's margin category (margin per kg)
 * 2. Get today's plant price for 11.8kg cylinder
 * 3. Calculate cost per kg: plantPrice / 11.8
 * 4. Add margin: (costPerKg + marginPerKg)
 * 5. Calculate final prices for all cylinder sizes:
 *    - 11.8kg: endPricePerKg × 11.8
 *    - 15kg: endPricePerKg × 15
 *    - 45.4kg: endPricePerKg × 45.4
 */

// GET /api/pricing/calculate?customerId=xxx&customerType=B2C
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json(
        { error: 'Unauthorized', message: 'Authentication required' },
        { status: 401 }
      );
    }

    const regionId = getActiveRegionId(request);
    const regionScope = regionScopedWhere(regionId);

    const { searchParams } = new URL(request.url);
    const customerId = searchParams.get('customerId');
    const customerType = searchParams.get('customerType') || 'B2C';

    if (!customerId) {
      return NextResponse.json(
        { error: 'Validation Error', message: 'Customer ID is required' },
        { status: 400 }
      );
    }

    // Get customer with margin category (region-scoped)
    let customer: any;
    let category: any;

    if (customerType === 'B2C') {
      customer = await prisma.b2CCustomer.findFirst({
        where: { id: customerId, ...regionScope },
        include: { marginCategory: true }
      });
    } else {
      customer = await prisma.customer.findFirst({
        where: { id: customerId, ...regionScope },
        include: { marginCategory: true }
      });
    }

    if (!customer) {
      return NextResponse.json(
        { error: 'Not Found', message: 'Customer not found' },
        { status: 404 }
      );
    }

    category = customer.marginCategory;

    // B2C: always use the single All Homes category. Auto-heal deployed customers
    // that were created without marginCategoryId (or with a stale/custom category).
    if (customerType === 'B2C') {
      try {
        await ensureB2cCustomerAllHomes(customerId, customer.marginCategoryId);
        category = await getOrCreateB2cAllHomesCategory();
      } catch (assignError) {
        console.error('Failed to assign B2C All Homes category:', assignError);
        if (!category) {
          return NextResponse.json(
            {
              error: 'Configuration Error',
              message: 'B2C All Homes margin category is missing. Initialize B2C defaults in Pricing.',
            },
            { status: 400 }
          );
        }
      }
    } else if (!category) {
      return NextResponse.json(
        { error: 'Configuration Error', message: 'Customer margin category not assigned' },
        { status: 400 }
      );
    }

    // Get today's plant price (region-scoped)
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let plantPrice = await prisma.dailyPlantPrice.findFirst({
      where: { date: today, ...regionScope }
    });

    if (!plantPrice) {
      plantPrice = await prisma.dailyPlantPrice.findFirst({
        where: regionScope,
        orderBy: { date: 'desc' }
      });
    }

    // Legacy rows may have regionId null (pre multi-region). Prefer scoped, then fall back.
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

    if (!plantPrice) {
      return NextResponse.json(
        { error: 'Configuration Error', message: 'No plant price set for today' },
        { status: 400 }
      );
    }

    // Calculate sale prices from dailyPlantPrice + margin (unchanged)
    const plantPrice118kg = parseFloat(plantPrice.plantPrice118kg.toString());
    const marginPerKg = parseFloat(category.marginPerKg.toString());

    const costPerKg = plantPrice118kg / 11.8;
    const endPricePerKg = costPerKg + marginPerKg;

    // Resolve actual cost base (11.8kg) from the latest active gas purchase;
    // fall back to plantPrice118kg when no active gas purchase with basePricePer11_8kg exists yet.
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

    const prices = {
      plantPrice: {
        date: plantPrice.date,
        price118kg: plantPrice118kg,
        notes: plantPrice.notes
      },
      costBasePrice: {
        price118kg: effectiveCostBase118kg,
        source: hasGasPurchaseBase ? 'LAST_GAS_PURCHASE' : 'PLANT_PRICE_FALLBACK',
        purchaseDate: latestGasPurchase?.purchaseDate ?? null,
        invoiceNumber: latestGasPurchase?.invoiceNumber ?? null,
      },
      customer: {
        id: customer.id,
        name: customer.name,
        type: customerType
      },
      category: {
        id: category.id,
        name: category.name,
        marginPerKg: marginPerKg
      },
      calculation: {
        costPerKg: Math.round(costPerKg * 100) / 100,
        endPricePerKg: Math.round(endPricePerKg * 100) / 100
      },
      finalPrices: {
        domestic118kg: Math.round(endPricePerKg * 11.8),
        standard15kg: Math.round(endPricePerKg * 15),
        commercial454kg: Math.round(endPricePerKg * 45.4)
      }
    };

    return NextResponse.json(prices);
  } catch (error) {
    console.error('Error calculating prices:', error);
    return NextResponse.json(
      { error: 'Internal Server Error', message: 'Failed to calculate prices' },
      { status: 500 }
    );
  }
}

// POST /api/pricing/calculate - Batch calculation with custom parameters
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json(
        { error: 'Unauthorized', message: 'Authentication required' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { plantPrice118kg, marginPerKg } = body;

    if (!plantPrice118kg || !marginPerKg) {
      return NextResponse.json(
        { error: 'Validation Error', message: 'Plant price and margin per kg are required' },
        { status: 400 }
      );
    }

    const costPerKg = parseFloat(plantPrice118kg) / 11.8;
    const endPricePerKg = costPerKg + parseFloat(marginPerKg);

    const prices = {
      calculation: {
        costPerKg: Math.round(costPerKg * 100) / 100,
        endPricePerKg: Math.round(endPricePerKg * 100) / 100
      },
      finalPrices: {
        domestic118kg: Math.round(endPricePerKg * 11.8),
        standard15kg: Math.round(endPricePerKg * 15),
        commercial454kg: Math.round(endPricePerKg * 45.4)
      }
    };

    return NextResponse.json(prices);
  } catch (error) {
    console.error('Error calculating batch prices:', error);
    return NextResponse.json(
      { error: 'Internal Server Error', message: 'Failed to calculate prices' },
      { status: 500 }
    );
  }
}
