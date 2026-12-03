import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getActiveRegionId } from '@/lib/region';
import { resolveFinancialPeriod } from '@/lib/financial-period';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> } // Correct type for dynamic routes in Next.js 15
) {
    try {
        const session = await getServerSession(authOptions);

        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { id } = await params;
        const activeRegionId = getActiveRegionId(request);
        const { searchParams } = new URL(request.url);
        const loadAll = searchParams.get('all') === 'true';
        const periodParam = searchParams.get('period');

        const dateRangeWhere =
            periodParam === 'day' || periodParam === 'month' || periodParam === 'year'
                ? (() => {
                    const resolved = resolveFinancialPeriod({
                        period: periodParam,
                        date: searchParams.get('date'),
                        month: searchParams.get('month'),
                        year: searchParams.get('year'),
                    });
                    return { createdAt: { gte: resolved.startDate, lte: resolved.endDate } };
                })()
                : {};

        const activityLogs = await prisma.activityLog.findMany({
            where: {
                userId: id,
                ...(activeRegionId ? { regionId: activeRegionId } : {}),
                ...dateRangeWhere,
            },
            orderBy: { createdAt: 'desc' },
            ...(loadAll ? {} : { take: 50 }),
            select: {
                id: true,
                action: true,
                details: true,
                link: true,
                createdAt: true,
                region: {
                    select: { id: true, name: true, code: true },
                },
            },
        });

        return NextResponse.json(activityLogs);

    } catch (error) {
        console.error('Error fetching activity logs:', error);
        return NextResponse.json(
            { error: 'Failed to fetch activity logs' },
            { status: 500 }
        );
    }
}
