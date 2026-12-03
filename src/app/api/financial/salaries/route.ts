import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { format } from 'date-fns';
import { logActivity, ActivityAction } from '@/lib/activityLogger';
import { notifyUserActivity } from '@/lib/superAdminNotifier';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireAdmin } from '@/lib/apiAuth';
import { resolveFinancialPeriod } from '@/lib/financial-period';
import { normalizePaymentMethodKey } from '@/lib/payment-methods';
export async function GET(request: NextRequest) {
    try {
        const auth = await requireAdmin();
        if (!auth.ok) return auth.response;
        const regionId = getActiveRegionId(request);
        const regionScope = regionScopedWhere(regionId);
        const { searchParams } = new URL(request.url);
        const resolved = resolveFinancialPeriod({
            period: searchParams.get('period'),
            date: searchParams.get('date'),
            month: searchParams.get('month'),
            year: searchParams.get('year'),
        });
        const { startDate, endDate, period, month, year, date, label } = resolved;

        // Period filter for salary records:
        // day → paidDate range; month → month+year fields; year → year field only; all → all records
        const salaryWhere =
            period === 'all'
                ? { ...regionScope }
                : period === 'day'
                ? { paidDate: { gte: startDate, lte: endDate }, ...regionScope }
                : period === 'year'
                    ? { year, ...regionScope }
                    : { month: month!, year, ...regionScope };

        // Fetch active users (employees) — SUPER_ADMINs are global; ADMINs are region-scoped.
        // Show employees that belong to this region OR are unassigned (super-admins).
        const users = await prisma.user.findMany({
            where: {
                isActive: true,
                ...(regionId ? { OR: [{ regionId }, { regionId: null }] } : {}),
            },
            select: {
                id: true,
                name: true,
                firstName: true,
                lastName: true,
                email: true,
                role: true,
                phone: true,
            },
            orderBy: { name: 'asc' },
        });
        // Fetch salary records for the selected period — scope by region.
        const salaryRecords = await prisma.salaryRecord.findMany({
            where: salaryWhere,
            include: {
                user: {
                    select: { id: true, name: true, firstName: true, lastName: true, role: true },
                },
            },
            orderBy: { paidDate: 'desc' },
        });
        const paidUserIds = new Set(salaryRecords.map((s) => s.userId));
        const totalsByUser = new Map<string, { totalAmount: number; paymentCount: number; lastPaidDate: Date }>();
        for (const record of salaryRecords) {
            const amount = Number(record.amount);
            const current = totalsByUser.get(record.userId);
            if (!current) {
                totalsByUser.set(record.userId, {
                    totalAmount: amount,
                    paymentCount: 1,
                    lastPaidDate: record.paidDate,
                });
                continue;
            }
            current.totalAmount += amount;
            current.paymentCount += 1;
            if (record.paidDate > current.lastPaidDate) {
                current.lastPaidDate = record.paidDate;
            }
        }
        // One status row per employee: period payments are summed, not replaced.
        const employees = users.map((user) => {
            const totals = totalsByUser.get(user.id);
            return {
                id: user.id,
                name: user.name || `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
                role: user.role,
                email: user.email,
                phone: user.phone,
                isPaid: Boolean(totals && totals.paymentCount > 0),
                totalAmount: totals?.totalAmount || 0,
                paymentCount: totals?.paymentCount || 0,
                lastPaidDate: totals?.lastPaidDate || null,
            };
        });
        // Salary history for the same period (reasonable limit)
        const history = await prisma.salaryRecord.findMany({
            where: salaryWhere,
            take: 50,
            orderBy: { paidDate: 'desc' },
            include: {
                user: {
                    select: { id: true, name: true, firstName: true, lastName: true, role: true },
                },
            },
        });
        const totalPaid = salaryRecords.reduce((sum, s) => sum + Number(s.amount), 0);
        const totalEmployees = users.length;
        const paidCount = paidUserIds.size;
        return NextResponse.json({
            employees,
            history: history.map((h) => ({
                id: h.id,
                userId: h.userId,
                employeeName: h.user.name || `${h.user.firstName || ''} ${h.user.lastName || ''}`.trim(),
                role: h.user.role,
                amount: Number(h.amount),
                month: h.month,
                year: h.year,
                monthLabel: format(new Date(h.year, h.month - 1, 1), 'MMMM yyyy'),
                paidDate: h.paidDate,
                paymentMethod: h.paymentMethod,
                notes: h.notes,
            })),
            summary: {
                totalEmployees,
                paidCount,
                unpaidCount: totalEmployees - paidCount,
                totalPaid,
            },
            period,
            date,
            month,
            year,
            label,
        });
    } catch (error) {
        console.error('Salaries API error:', error);
        return NextResponse.json({ error: 'Failed to fetch salary data' }, { status: 500 });
    }
}
export async function POST(request: NextRequest) {
    try {
        const auth = await requireAdmin();
        if (!auth.ok) return auth.response;
        const session = auth.session;
        const regionId = getActiveRegionId(request);
        const body = await request.json();
        const { userId, amount, month, year, paymentMethod, notes, paidDate } = body;
        if (!userId || !amount || !month || !year) {
            return NextResponse.json(
                { error: 'Missing required fields: userId, amount, month, year' },
                { status: 400 }
            );
        }
        const parsedAmount = parseFloat(amount);
        if (isNaN(parsedAmount) || parsedAmount <= 0) {
            return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
        }
        let paidAt = new Date();
        if (paidDate !== undefined && paidDate !== null && paidDate !== '') {
            paidAt = new Date(paidDate);
            if (Number.isNaN(paidAt.getTime())) {
                return NextResponse.json({ error: 'Invalid paid date' }, { status: 400 });
            }
        }
        // Verify user exists
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
            return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
        }
        const methodKey = normalizePaymentMethodKey(paymentMethod) || 'CASH';
        const salaryRecord = await prisma.salaryRecord.create({
            data: {
                userId,
                amount: parsedAmount,
                month: parseInt(month),
                year: parseInt(year),
                paidDate: paidAt,
                paymentMethod: methodKey,
                notes: notes || null,
                createdBy: session.user.id,
                ...(regionId ? { regionId } : {}),
            },
            include: {
                user: {
                    select: { id: true, name: true, role: true },
                },
            },
        });
        try {
            const monthLabel = format(new Date(parseInt(year), parseInt(month) - 1, 1), 'MMMM yyyy');
            const employeeName = salaryRecord.user.name || user.email || 'Employee';
            const link = `/team/${userId}`;
            await logActivity({
                userId: session.user.id,
                action: ActivityAction.SALARY_PAID,
                entityType: 'SALARY_RECORD',
                entityId: salaryRecord.id,
                details: `Paid Rs ${parsedAmount.toLocaleString()} salary to ${employeeName} for ${monthLabel}`,
                link,
                regionId,
                metadata: {
                    salaryId: salaryRecord.id,
                    employeeId: userId,
                    employeeName,
                    amount: parsedAmount,
                    month: parseInt(month),
                    year: parseInt(year),
                    paymentMethod: salaryRecord.paymentMethod,
                },
            });
            await notifyUserActivity({
                actorId: session.user.id,
                actorName: session.user.name || session.user.email || 'A user',
                title: 'Salary paid',
                message: `${session.user.name || session.user.email} paid Rs ${parsedAmount.toLocaleString()} salary to ${employeeName} for ${monthLabel}.`,
                link,
                priority: 'MEDIUM',
                regionId,
                metadata: {
                    domain: 'SALARY_RECORD',
                    salaryId: salaryRecord.id,
                    employeeId: userId,
                    employeeName,
                    amount: parsedAmount,
                },
            });
        } catch (sideEffectError) {
            console.error('Salary side effects failed:', sideEffectError);
        }
        return NextResponse.json(salaryRecord, { status: 201 });
    } catch (error) {
        console.error('Salary creation error:', error);
        return NextResponse.json({ error: 'Failed to record salary' }, { status: 500 });
    }
}