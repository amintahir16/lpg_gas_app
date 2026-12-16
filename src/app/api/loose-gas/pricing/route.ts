import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/apiAuth';
import { getActiveRegionId } from '@/lib/region';
import { resolveLooseGasPricing } from '@/lib/loose-gas-pricing';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const regionId = getActiveRegionId(request);
    const pricing = await resolveLooseGasPricing(regionId);
    const isSuperAdmin = auth.session.user.role === 'SUPER_ADMIN';

    if (!isSuperAdmin) {
      return NextResponse.json({
        sellPricePerKg: pricing.sellPricePerKg,
        plantPrice118kg: pricing.plantPrice118kg,
        marginPerKg: pricing.marginPerKg,
        categoryName: pricing.categoryName,
        hasPlantPrice: pricing.hasPlantPrice,
      });
    }

    return NextResponse.json(pricing);
  } catch (error) {
    console.error('Error resolving loose gas pricing:', error);
    return NextResponse.json(
      { error: 'Failed to load loose gas pricing' },
      { status: 500 },
    );
  }
}

