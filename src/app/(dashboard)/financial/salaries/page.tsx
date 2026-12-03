'use client';
import { Fragment, useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
    ArrowLeftIcon, UserGroupIcon, CheckCircleIcon,
    XCircleIcon, BanknotesIcon, TrashIcon, PencilIcon,
    ChevronRightIcon, ChevronDownIcon
} from '@heroicons/react/24/outline';
import { CustomSelect } from '@/components/ui/select-custom';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import {
    buildFinancialPeriodQuery,
    combineLocalDateAndTime,
    formatLocalDateInput,
    formatLocalTimeInput,
    resolveFinancialPeriod,
    todayLocalDate,
    nowLocalTime,
    type FinancialPeriodMode,
} from '@/lib/financial-period';
import { FinancialPeriodFilter } from '@/components/FinancialPeriodFilter';
import {
    PAYMENT_METHOD_OPTIONS,
    formatPaymentMethodLabel,
} from '@/lib/payment-methods';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';

interface Employee {
    id: string;
    name: string;
    role: string;
    email: string;
    phone: string;
    isPaid: boolean;
    totalAmount: number;
    paymentCount: number;
    lastPaidDate: string | null;
}
interface SalaryHistory {
    id: string;
    userId?: string;
    employeeName: string;
    role: string;
    amount: number;
    month: number;
    year: number;
    monthLabel: string;
    paidDate: string;
    paymentMethod: string;
    notes: string | null;
}
interface EditingSalary {
    id: string;
    employeeName: string;
    amount: number;
    paidDate: string;
    paymentMethod: string;
    notes: string | null;
    monthLabel: string;
}
const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];
export default function SalariesPage() {
    const { options: paymentMethodOptions, formatLabel: formatWalletLabel } = usePaymentWallets();
    const { confirm, dialog: confirmDialog } = useConfirmDialog();
    const router = useRouter();
    const { data: session } = useSession();
    const backHref = session?.user?.role === 'SUPER_ADMIN' ? '/financial' : '/dashboard';
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [history, setHistory] = useState<SalaryHistory[]>([]);
    const [summary, setSummary] = useState({ totalEmployees: 0, paidCount: 0, unpaidCount: 0, totalPaid: 0 });
    const [loading, setLoading] = useState(true);
    const [period, setPeriod] = useState<FinancialPeriodMode>('month');
    const [date, setDate] = useState(todayLocalDate);
    const [month, setMonth] = useState(new Date().getMonth() + 1);
    const [year, setYear] = useState(new Date().getFullYear());
    const [periodLabel, setPeriodLabel] = useState('');
    const [showPayModal, setShowPayModal] = useState(false);
    const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
    const [editingSalary, setEditingSalary] = useState<EditingSalary | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [expandedEmployees, setExpandedEmployees] = useState<Record<string, boolean>>({});

    const resolved = useMemo(
        () => resolveFinancialPeriod({ period, date, month, year }),
        [period, date, month, year]
    );
    const resolvedLabel = resolved.label;
    const [payDate, setPayDate] = useState(todayLocalDate);
    const [payTime, setPayTime] = useState(nowLocalTime);
    const payDateMonthLabel = useMemo(() => {
        const match = /^(\d{4})-(\d{2})/.exec(payDate);
        if (!match) return '';
        const monthIndex = parseInt(match[2], 10) - 1;
        if (monthIndex < 0 || monthIndex > 11) return '';
        return `${monthNames[monthIndex]} ${match[1]}`;
    }, [payDate]);
    const payDatePeriod = useMemo(() => {
        const match = /^(\d{4})-(\d{2})/.exec(payDate);
        if (!match) return null;
        const nextMonth = parseInt(match[2], 10);
        const nextYear = parseInt(match[1], 10);
        if (!nextMonth || !nextYear) return null;
        return { month: nextMonth, year: nextYear };
    }, [payDate]);
    const [payMonthTotals, setPayMonthTotals] = useState({ totalAmount: 0, paymentCount: 0 });

    useEffect(() => {
        fetchData();
    }, [period, date, month, year]);

    useEffect(() => {
        if (!showPayModal || !selectedEmployee || !payDatePeriod) {
            setPayMonthTotals({ totalAmount: 0, paymentCount: 0 });
            return;
        }

        const pageIsSameMonth =
            period === 'month' && month === payDatePeriod.month && year === payDatePeriod.year;
        if (pageIsSameMonth) {
            setPayMonthTotals({
                totalAmount: selectedEmployee.totalAmount || 0,
                paymentCount: selectedEmployee.paymentCount || 0,
            });
            return;
        }

        let cancelled = false;
        setPayMonthTotals({ totalAmount: 0, paymentCount: 0 });
        const loadPayMonthTotals = async () => {
            try {
                const res = await fetch(
                    `/api/financial/salaries?${buildFinancialPeriodQuery({
                        period: 'month',
                        date: payDate,
                        month: payDatePeriod.month,
                        year: payDatePeriod.year,
                    })}`
                );
                if (!res.ok || cancelled) return;
                const data = await res.json();
                const emp = (data.employees || []).find((row: Employee) => row.id === selectedEmployee.id);
                if (!cancelled) {
                    setPayMonthTotals({
                        totalAmount: emp?.totalAmount || 0,
                        paymentCount: emp?.paymentCount || 0,
                    });
                }
            } catch {
                if (!cancelled) setPayMonthTotals({ totalAmount: 0, paymentCount: 0 });
            }
        };
        void loadPayMonthTotals();
        return () => {
            cancelled = true;
        };
    }, [showPayModal, selectedEmployee, payDatePeriod, period, month, year, payDate]);

    const fetchData = async () => {
        try {
            setLoading(true);
            const res = await fetch(
                `/api/financial/salaries?${buildFinancialPeriodQuery({ period, date, month, year })}`
            );
            if (res.ok) {
                const data = await res.json();
                setEmployees(data.employees || []);
                setHistory(data.history || []);
                setSummary(data.summary || { totalEmployees: 0, paidCount: 0, unpaidCount: 0, totalPaid: 0 });
                setPeriodLabel(data.label || resolvedLabel);
            }
        } catch (err) {
            console.error('Error:', err);
        } finally {
            setLoading(false);
        }
    };

    const showPeriodForPaidDate = (paidAt: Date) => {
        const recordMonth = paidAt.getMonth() + 1;
        const recordYear = paidAt.getFullYear();
        const paidDateIso = formatLocalDateInput(paidAt);
        if (period === 'month' && (month !== recordMonth || year !== recordYear)) {
            setMonth(recordMonth);
            setYear(recordYear);
        } else if (period === 'day' && date !== paidDateIso) {
            setDate(paidDateIso);
        } else if (period === 'year' && year !== recordYear) {
            setYear(recordYear);
        } else {
            fetchData();
        }
    };

    const openPaySalary = (emp: Employee) => {
        setError(null);
        setEditingSalary(null);
        setPayDate(todayLocalDate());
        setPayTime(nowLocalTime());
        setSelectedEmployee(emp);
        setShowPayModal(true);
    };
    const handlePaySalary = async (formData: any) => {
        try {
            setSubmitting(true);
            setError(null);
            const paidAt = formData.paidDate ? new Date(formData.paidDate) : new Date();
            if (Number.isNaN(paidAt.getTime())) {
                throw new Error('Invalid paid date');
            }
            const recordMonth = paidAt.getMonth() + 1;
            const recordYear = paidAt.getFullYear();
            const res = await fetch('/api/financial/salaries', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...formData,
                    month: recordMonth,
                    year: recordYear,
                }),
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || 'Failed to record salary');
            }
            setShowPayModal(false);
            setSelectedEmployee(null);
            showPeriodForPaidDate(paidAt);
        } catch (err: any) {
            setError(err.message);
        } finally {
            setSubmitting(false);
        }
    };
    const openEditSalary = (record: EditingSalary) => {
        setError(null);
        setShowPayModal(false);
        setSelectedEmployee(null);
        setEditingSalary(record);
    };
    const closeEditSalary = () => {
        setEditingSalary(null);
        setError(null);
    };
    const handleUpdateSalary = async (formData: { amount: FormDataEntryValue | null; paymentMethod: FormDataEntryValue | null; notes: FormDataEntryValue | null; paidDate: string }) => {
        if (!editingSalary) return;
        try {
            setSubmitting(true);
            setError(null);
            const res = await fetch(`/api/financial/salaries/${editingSalary.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    amount: formData.amount,
                    paymentMethod: formData.paymentMethod,
                    notes: formData.notes || null,
                    paidDate: formData.paidDate,
                }),
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || 'Failed to update salary');
            }
            closeEditSalary();
            const paidAt = formData.paidDate ? new Date(formData.paidDate) : null;
            if (paidAt && !Number.isNaN(paidAt.getTime())) {
                showPeriodForPaidDate(paidAt);
            } else {
                fetchData();
            }
        } catch (err: any) {
            setError(err.message);
        } finally {
            setSubmitting(false);
        }
    };
    const handleDeleteSalary = async (id: string) => {
        const ok = await confirm({
            title: 'Delete salary record',
            description: 'Are you sure you want to delete this salary record?',
            confirmLabel: 'OK',
            cancelLabel: 'Cancel',
            variant: 'destructive',
        });
        if (!ok) return;
        try {
            const res = await fetch(`/api/financial/salaries/${id}`, { method: 'DELETE' });
            if (!res.ok) throw new Error('Failed to delete');
            fetchData();
        } catch (err: any) {
            setError(err.message);
        }
    };
    const formatCurrency = (amount: number) =>
        new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(amount);
    const formatDate = (dateStr: string) => new Date(dateStr).toLocaleDateString('en-PK', { year: 'numeric', month: 'short', day: 'numeric' });
    const getRoleBadge = (role: string) => {
        const colors: Record<string, string> = {
            SUPER_ADMIN: 'bg-red-50 text-red-700 border-red-200',
            ADMIN: 'bg-blue-50 text-blue-700 border-blue-200',
            DELIVERY_GUY: 'bg-teal-50 text-teal-700 border-teal-200',
            USER: 'bg-gray-50 text-gray-700 border-gray-200',
        };
        return colors[role] || colors.USER;
    };
    const displayLabel = periodLabel || resolvedLabel;

    const groupedHistory = useMemo(() => {
        const groups = new Map<string, {
            key: string;
            employeeName: string;
            role: string;
            records: SalaryHistory[];
            totalAmount: number;
            latestPaidDate: string;
            monthLabels: string[];
            methods: string[];
        }>();

        for (const record of history) {
            const key = record.userId || `${record.employeeName}::${record.role}`;
            const existing = groups.get(key);
            if (!existing) {
                groups.set(key, {
                    key,
                    employeeName: record.employeeName,
                    role: record.role,
                    records: [record],
                    totalAmount: Number(record.amount) || 0,
                    latestPaidDate: record.paidDate,
                    monthLabels: [record.monthLabel],
                    methods: [record.paymentMethod],
                });
                continue;
            }
            existing.records.push(record);
            existing.totalAmount += Number(record.amount) || 0;
            if (new Date(record.paidDate) > new Date(existing.latestPaidDate)) {
                existing.latestPaidDate = record.paidDate;
            }
            if (!existing.monthLabels.includes(record.monthLabel)) {
                existing.monthLabels.push(record.monthLabel);
            }
            if (!existing.methods.includes(record.paymentMethod)) {
                existing.methods.push(record.paymentMethod);
            }
        }

        return Array.from(groups.values()).map((group) => ({
            ...group,
            records: [...group.records].sort(
                (a, b) => new Date(b.paidDate).getTime() - new Date(a.paidDate).getTime()
            ),
            monthsDisplay:
                group.monthLabels.length === 1
                    ? group.monthLabels[0]
                    : `${group.monthLabels.length} months`,
            methodDisplay:
                group.methods.length === 1
                    ? formatWalletLabel(group.methods[0])
                    : `${group.methods.length} methods`,
        }));
    }, [history, formatWalletLabel]);

    const toggleEmployeeGroup = (key: string) => {
        setExpandedEmployees((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    return (
        <div className="space-y-6 max-w-[1200px] mx-auto">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-4">
                    <Button variant="outline" size="sm" onClick={() => router.push(backHref)} className="flex items-center justify-center h-9 w-9 p-0 shrink-0" aria-label="Back">
                        <ArrowLeftIcon className="w-4 h-4" />
                    </Button>
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900 flex items-center">
                            <UserGroupIcon className="w-7 h-7 mr-2 text-blue-600" /> Employee Salaries
                        </h1>
                        <p className="text-sm text-gray-600">Record and manage employee salary payments</p>
                    </div>
                </div>
                <FinancialPeriodFilter
                    period={period}
                    date={date}
                    month={month}
                    year={year}
                    onPeriodChange={setPeriod}
                    onDateChange={setDate}
                    onMonthChange={setMonth}
                    onYearChange={setYear}
                />
            </div>
            {/* Error Display */}
            {error && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-center justify-between">
                    <p className="text-sm text-red-800 font-medium">{error}</p>
                    <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700"><XCircleIcon className="w-5 h-5" /></button>
                </div>
            )}
            {/* Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <Card className="border-0 shadow-sm bg-gradient-to-br from-blue-500 to-indigo-600">
                    <CardContent className="p-4">
                        <p className="text-sm font-medium text-blue-100">Total Employees</p>
                        <p className="text-2xl font-bold text-white">{summary.totalEmployees}</p>
                    </CardContent>
                </Card>
                <Card className="border-0 shadow-sm bg-gradient-to-br from-emerald-500 to-emerald-600">
                    <CardContent className="p-4">
                        <p className="text-sm font-medium text-emerald-100">Paid</p>
                        <p className="text-2xl font-bold text-white">{summary.paidCount}</p>
                    </CardContent>
                </Card>
                <Card className="border-0 shadow-sm bg-gradient-to-br from-amber-500 to-amber-600">
                    <CardContent className="p-4">
                        <p className="text-sm font-medium text-amber-100">Unpaid</p>
                        <p className="text-2xl font-bold text-white">{summary.unpaidCount}</p>
                    </CardContent>
                </Card>
                <Card className="border-0 shadow-sm bg-gradient-to-br from-violet-500 to-violet-600">
                    <CardContent className="p-4">
                        <p className="text-sm font-medium text-violet-100">Total Paid</p>
                        <p className="text-2xl font-bold text-white">{formatCurrency(summary.totalPaid)}</p>
                    </CardContent>
                </Card>
            </div>
            {/* Employee Salary Status */}
            <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
                <CardHeader>
                    <CardTitle className="text-lg">Salary Status — {displayLabel}</CardTitle>
                    <CardDescription>Pay as many times as needed — amounts in this period are added together. Edit or delete individual payments in history below.</CardDescription>
                </CardHeader>
                <CardContent>
                    {loading ? (
                        <div className="py-8 text-center text-gray-500">Loading...</div>
                    ) : employees.length === 0 ? (
                        <div className="py-8 text-center text-gray-500">No employees found</div>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table className="min-w-[650px]">
                                <TableHeader>
                                    <TableRow className="bg-gray-50/50">
                                        <TableHead className="font-semibold">Employee</TableHead>
                                        <TableHead className="font-semibold">Role</TableHead>
                                        <TableHead className="font-semibold text-right">Salary Amount</TableHead>
                                        <TableHead className="font-semibold text-center">Status</TableHead>
                                        <TableHead className="font-semibold">Paid Date</TableHead>
                                        <TableHead className="font-semibold text-center">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {employees.map((emp) => (
                                        <TableRow key={emp.id} className={emp.isPaid ? 'bg-emerald-50/30' : ''}>
                                            <TableCell>
                                                <div>
                                                    <p className="font-medium text-gray-900">{emp.name}</p>
                                                    <p className="text-xs text-gray-500">{emp.email}</p>
                                                </div>
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="outline" className={getRoleBadge(emp.role)}>
                                                    {emp.role.replace('_', ' ')}
                                                </Badge>
                                            </TableCell>
                                            <TableCell className="text-right">
                                                {emp.paymentCount > 0 ? (
                                                    <div>
                                                        <p className="font-bold text-gray-900">{formatCurrency(emp.totalAmount)}</p>
                                                        <p className="text-[11px] font-medium text-gray-500">
                                                            {emp.paymentCount} {emp.paymentCount === 1 ? 'payment' : 'payments'}
                                                        </p>
                                                    </div>
                                                ) : (
                                                    <span className="font-bold">—</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="text-center">
                                                {emp.isPaid ? (
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                                                        <CheckCircleIcon className="w-3.5 h-3.5" /> Paid
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                                        <XCircleIcon className="w-3.5 h-3.5" /> Unpaid
                                                    </span>
                                                )}
                                            </TableCell>
                                            <TableCell className="text-gray-600" suppressHydrationWarning>
                                                {emp.lastPaidDate ? formatDate(emp.lastPaidDate) : '—'}
                                            </TableCell>
                                            <TableCell className="text-center">
                                                <Button
                                                    size="sm"
                                                    onClick={() => openPaySalary(emp)}
                                                    className="bg-blue-600 hover:bg-blue-700 text-white"
                                                >
                                                    <BanknotesIcon className="w-4 h-4 mr-1" /> Pay Salary
                                                </Button>
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>
            {/* Salary History */}
            <Card className="border-0 shadow-sm bg-white/80 backdrop-blur-sm">
                <CardHeader>
                    <CardTitle className="text-lg">Salary Payment History</CardTitle>
                    <CardDescription>Payments are grouped by employee for {displayLabel}. Click a row to expand individual payments.</CardDescription>
                </CardHeader>
                <CardContent>
                    {history.length === 0 ? (
                        <div className="py-6 text-center text-gray-500">No salary records yet</div>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table className="min-w-[680px]">
                                <TableHeader>
                                    <TableRow className="bg-gray-50/50">
                                        <TableHead className="font-semibold">Employee</TableHead>
                                        <TableHead className="font-semibold">Month</TableHead>
                                        <TableHead className="font-semibold text-right">Amount</TableHead>
                                        <TableHead className="font-semibold">Payment Method</TableHead>
                                        <TableHead className="font-semibold">Paid Date</TableHead>
                                        <TableHead className="font-semibold">Notes</TableHead>
                                        <TableHead className="font-semibold text-center">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {groupedHistory.map((group) => {
                                        const isExpanded = Boolean(expandedEmployees[group.key]);
                                        const paymentCount = group.records.length;
                                        return (
                                            <Fragment key={group.key}>
                                                <TableRow
                                                    onClick={() => toggleEmployeeGroup(group.key)}
                                                    className={`cursor-pointer transition-colors ${isExpanded ? 'bg-emerald-50/40 hover:bg-emerald-50/60' : 'hover:bg-gray-50/80'}`}
                                                >
                                                    <TableCell>
                                                        <div className="flex items-center gap-2.5">
                                                            <span className="inline-flex items-center justify-center w-5 h-5 rounded text-gray-500">
                                                                {isExpanded ? (
                                                                    <ChevronDownIcon className="w-4 h-4" />
                                                                ) : (
                                                                    <ChevronRightIcon className="w-4 h-4" />
                                                                )}
                                                            </span>
                                                            <div>
                                                                <p className="font-semibold text-gray-900">{group.employeeName}</p>
                                                                <p className="text-xs text-gray-500">{group.role.replace('_', ' ')}</p>
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span className="font-medium text-gray-900">{group.monthsDisplay}</span>
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-700">
                                                                {paymentCount} {paymentCount === 1 ? 'payment' : 'payments'}
                                                            </span>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="text-right font-bold text-emerald-700">
                                                        {formatCurrency(group.totalAmount)}
                                                    </TableCell>
                                                    <TableCell>
                                                        <Badge variant="outline">{group.methodDisplay}</Badge>
                                                    </TableCell>
                                                    <TableCell className="text-gray-600" suppressHydrationWarning>
                                                        {formatDate(group.latestPaidDate)}
                                                    </TableCell>
                                                    <TableCell className="text-gray-400 text-xs">
                                                        {isExpanded ? 'Showing breakdown' : 'Click to view'}
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            aria-expanded={isExpanded}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                toggleEmployeeGroup(group.key);
                                                            }}
                                                            className="text-xs text-gray-600 hover:text-gray-900 h-7 px-2.5"
                                                        >
                                                            {isExpanded ? 'Hide' : 'View'}
                                                        </Button>
                                                    </TableCell>
                                                </TableRow>
                                                {isExpanded &&
                                                    group.records.map((record, idx) => (
                                                        <TableRow
                                                            key={record.id}
                                                            className="bg-slate-50/75 hover:bg-slate-100/70 transition-colors"
                                                        >
                                                            <TableCell className="pl-11">
                                                                <div className="flex items-center gap-2">
                                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                                                                    <span className="text-xs font-medium text-gray-600">
                                                                        Payment #{paymentCount - idx}
                                                                    </span>
                                                                </div>
                                                            </TableCell>
                                                            <TableCell className="text-sm text-gray-700">{record.monthLabel}</TableCell>
                                                            <TableCell className="text-right font-semibold text-emerald-700">
                                                                {formatCurrency(record.amount)}
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge variant="outline">{formatWalletLabel(record.paymentMethod)}</Badge>
                                                            </TableCell>
                                                            <TableCell className="text-gray-600 text-sm" suppressHydrationWarning>
                                                                {formatDate(record.paidDate)}
                                                            </TableCell>
                                                            <TableCell className="text-gray-500 text-sm">{record.notes || '—'}</TableCell>
                                                            <TableCell className="text-center">
                                                                <div className="flex items-center justify-center gap-1">
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="sm"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            openEditSalary({
                                                                                id: record.id,
                                                                                employeeName: record.employeeName,
                                                                                amount: record.amount,
                                                                                paidDate: record.paidDate,
                                                                                paymentMethod: record.paymentMethod,
                                                                                notes: record.notes,
                                                                                monthLabel: record.monthLabel,
                                                                            });
                                                                        }}
                                                                        className="text-blue-600 hover:text-blue-800"
                                                                        title="Edit salary record"
                                                                    >
                                                                        <PencilIcon className="w-4 h-4" />
                                                                    </Button>
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="sm"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            handleDeleteSalary(record.id);
                                                                        }}
                                                                        className="text-red-600 hover:text-red-800"
                                                                        title="Delete salary record"
                                                                    >
                                                                        <TrashIcon className="w-4 h-4" />
                                                                    </Button>
                                                                </div>
                                                            </TableCell>
                                                        </TableRow>
                                                    ))}
                                            </Fragment>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>
            {/* Pay Salary Modal */}
            {showPayModal && selectedEmployee && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-xl p-5 w-full max-w-md shadow-2xl border border-gray-100 animate-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between mb-3">
                            <div>
                                <h2 className="text-lg font-bold text-gray-900">Pay Salary</h2>
                                <p className="text-[10px] text-gray-500 font-medium">
                                    Employee: <span className="text-blue-600 font-bold">{selectedEmployee.name}</span>
                                    {payDateMonthLabel ? ` — ${payDateMonthLabel}` : ''}
                                    {payMonthTotals.paymentCount > 0
                                        ? ` · already paid ${formatCurrency(payMonthTotals.totalAmount)} in ${payDateMonthLabel}`
                                        : ''}
                                </p>
                            </div>
                            <Button variant="ghost" size="sm" onClick={() => { setShowPayModal(false); setSelectedEmployee(null); setError(null); }} className="h-8 w-8 p-0 rounded-full">
                                <span className="text-xl">×</span>
                            </Button>
                        </div>

                        <form onSubmit={(e) => {
                            e.preventDefault();
                            const fd = new FormData(e.target as HTMLFormElement);
                            handlePaySalary({
                                userId: selectedEmployee.id,
                                amount: fd.get('amount'),
                                paymentMethod: fd.get('paymentMethod'),
                                notes: fd.get('notes') || null,
                                paidDate: combineLocalDateAndTime(
                                    String(fd.get('date') || payDate || todayLocalDate()),
                                    String(fd.get('time') || payTime || nowLocalTime())
                                ).toISOString(),
                            });
                        }} className="space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1">
                                    <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Paid Date</label>
                                    <Input
                                        name="date"
                                        type="date"
                                        value={payDate}
                                        onChange={(e) => setPayDate(e.target.value)}
                                        required
                                        className="h-9"
                                    />
                                </div>
                                <div className="space-y-1">
                                    <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Time</label>
                                    <Input
                                        name="time"
                                        type="time"
                                        value={payTime}
                                        onChange={(e) => setPayTime(e.target.value)}
                                        required
                                        className="h-9"
                                    />
                                </div>
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Salary Amount (PKR)</label>
                                <Input name="amount" type="number" placeholder="Enter amount" step="1" required className="h-9 font-bold text-emerald-700" />
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Payment Method (Wallet / Bank)</label>
                                <CustomSelect
                                    name="paymentMethod"
                                    defaultValue="CASH"
                                    options={paymentMethodOptions}
                                />
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Notes (Optional)</label>
                                <Input name="notes" type="text" placeholder="Any notes about this payment" className="h-9" />
                            </div>

                            <div className="flex justify-end gap-2 pt-2">
                                <Button type="button" variant="ghost" onClick={() => { setShowPayModal(false); setSelectedEmployee(null); setError(null); }} className="h-9 text-xs font-semibold">Cancel</Button>
                                <Button type="submit" disabled={submitting} className="bg-blue-600 hover:bg-blue-700 text-white h-9 px-6 text-xs font-bold shadow-md shadow-blue-200">
                                    {submitting ? 'Processing...' : 'Record Payment'}
                                </Button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            {editingSalary && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-xl p-5 w-full max-w-md shadow-2xl border border-gray-100 animate-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between mb-3">
                            <div>
                                <h2 className="text-lg font-bold text-gray-900">Edit Salary Record</h2>
                                <p className="text-[10px] text-gray-500 font-medium">
                                    Employee: <span className="text-blue-600 font-bold">{editingSalary.employeeName}</span> — {editingSalary.monthLabel}
                                </p>
                            </div>
                            <Button variant="ghost" size="sm" onClick={closeEditSalary} className="h-8 w-8 p-0 rounded-full">
                                <span className="text-xl">×</span>
                            </Button>
                        </div>

                        <form onSubmit={(e) => {
                            e.preventDefault();
                            const fd = new FormData(e.target as HTMLFormElement);
                            handleUpdateSalary({
                                amount: fd.get('amount'),
                                paymentMethod: fd.get('paymentMethod'),
                                notes: fd.get('notes') || null,
                                paidDate: combineLocalDateAndTime(
                                    String(fd.get('date') || formatLocalDateInput(editingSalary.paidDate)),
                                    String(fd.get('time') || formatLocalTimeInput(editingSalary.paidDate))
                                ).toISOString(),
                            });
                        }} className="space-y-3">
                            {error && (
                                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>
                            )}
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1">
                                    <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Paid Date</label>
                                    <Input name="date" type="date" defaultValue={formatLocalDateInput(editingSalary.paidDate)} required className="h-9" />
                                </div>
                                <div className="space-y-1">
                                    <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Time</label>
                                    <Input name="time" type="time" defaultValue={formatLocalTimeInput(editingSalary.paidDate)} required className="h-9" />
                                </div>
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Salary Amount (PKR)</label>
                                <Input name="amount" type="number" defaultValue={Number(editingSalary.amount)} step="1" required className="h-9 font-bold text-emerald-700" />
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Payment Method (Wallet / Bank)</label>
                                <CustomSelect
                                    name="paymentMethod"
                                    defaultValue={editingSalary.paymentMethod || 'CASH'}
                                    options={paymentMethodOptions}
                                />
                            </div>

                            <div className="space-y-1">
                                <label className="text-[9px] font-bold text-gray-400 uppercase tracking-widest block">Notes (Optional)</label>
                                <Input name="notes" type="text" defaultValue={editingSalary.notes || ''} placeholder="Any notes about this payment" className="h-9" />
                            </div>

                            <div className="flex justify-end gap-2 pt-2">
                                <Button type="button" variant="ghost" onClick={closeEditSalary} className="h-9 text-xs font-semibold">Cancel</Button>
                                <Button type="submit" disabled={submitting} className="bg-indigo-600 hover:bg-indigo-700 text-white h-9 px-6 text-xs font-bold shadow-md shadow-indigo-200">
                                    {submitting ? 'Saving...' : 'Update Record'}
                                </Button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
            {confirmDialog}
        </div>
    );
}
