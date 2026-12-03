import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { format } from 'date-fns';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { resolveFinancialPeriod } from '@/lib/financial-period';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);

        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const regionId = getActiveRegionId(request);
        const { id } = await params;
        const { searchParams } = new URL(request.url);
        const periodParam = searchParams.get('period');

        const baseWhere = { userId: id, ...regionScopedWhere(regionId) };

        let salaryRecords;
        if (periodParam === 'day' || periodParam === 'month' || periodParam === 'year') {
            const resolved = resolveFinancialPeriod({
                period: periodParam,
                date: searchParams.get('date'),
                month: searchParams.get('month'),
                year: searchParams.get('year'),
            });
            const periodWhere =
                resolved.period === 'day'
                    ? { paidDate: { gte: resolved.startDate, lte: resolved.endDate } }
                    : resolved.period === 'year'
                        ? { year: resolved.year }
                        : { month: resolved.month!, year: resolved.year };

            salaryRecords = await prisma.salaryRecord.findMany({
                where: { ...baseWhere, ...periodWhere },
                orderBy: [{ year: 'desc' }, { month: 'desc' }, { paidDate: 'desc' }],
            });
        } else {
            // Default ('all' or omitted): fetch the 5 most recent months first,
            // then load every payment inside those months so totals are never truncated mid-month.
            const recentMonths = await prisma.salaryRecord.findMany({
                where: baseWhere,
                select: { year: true, month: true },
                distinct: ['year', 'month'],
                orderBy: [{ year: 'desc' }, { month: 'desc' }],
                take: 5,
            });

                salaryRecords =
                recentMonths.length === 0
                    ? []
                    : await prisma.salaryRecord.findMany({
                        where: {
                            ...baseWhere,
                            OR: recentMonths.map((m) => ({ year: m.year, month: m.month })),
                        },
                        orderBy: [{ year: 'desc' }, { month: 'desc' }, { paidDate: 'desc' }],
                    });
        }

        const records = salaryRecords.map((r) => ({
            id: r.id,
            amount: Number(r.amount),
            month: r.month,
            year: r.year,
            monthLabel: format(new Date(r.year, r.month - 1, 1), 'MMMM yyyy'),
            paidDate: r.paidDate,
            paymentMethod: r.paymentMethod,
            notes: r.notes,
        }));

        return NextResponse.json(records);

    } catch (error) {
        console.error('Error fetching salary records:', error);
        return NextResponse.json(
            { error: 'Failed to fetch salary records' },
            { status: 500 }
        );
    }
}
