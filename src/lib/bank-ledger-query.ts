import { prisma } from '@/lib/db';
import { regionScopedWhere } from '@/lib/region';
import { billDiscountAmount } from '@/lib/b2b-bill-discount';
import { vendorNonDiscountPaymentWhere } from '@/lib/vendor-balance-discount';
import {
  buildPaymentMethodTotals,
  emptyPaymentMethodTotals,
  formatPaymentMethodLabel,
  normalizePaymentMethodKey,
  type BankWalletOption,
  type PaymentMethodValue,
} from '@/lib/payment-methods';
import {
  BANK_LEDGER_SOURCE_LABELS,
  coalesceEventDate,
  formatLedgerDateParts,
  summarizeLineItems,
  userDisplayName,
  type BankLedgerEntry,
  type BankLedgerSource,
} from '@/lib/bank-ledger';
import { formatB2bItemCylinderLabel } from '@/lib/b2b-transaction-item-variant';
import {
  isOwnerCapitalNote,
  isOwnerDrawingNote,
  stripEquityTag,
} from '@/lib/equity-calc';
import { formatLooseGasKg } from '@/lib/loose-gas-pricing';

function matchesMethod(raw: string | null | undefined, method: string): boolean {
  if (!raw || !method) return false;
  return normalizePaymentMethodKey(raw) === normalizePaymentMethodKey(method);
}

function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  if (code === 'P2021' || code === 'P2010') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /does not exist in the current database/i.test(message);
}

/** Run a ledger query; if the underlying table is not migrated yet, treat as empty. */
async function safeLedgerQuery<T>(label: string, query: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (isMissingRelationError(error)) {
      console.warn(`[bank-ledger] ${label} skipped — table missing in database. Run prisma migrate deploy.`);
      return fallback;
    }
    throw error;
  }
}

/** Match string payment-method columns safely (case-insensitive and formatted variants). */
function stringPaymentMethodWhere(
  field: 'paymentMethod' | 'toMethod' | 'fromMethod' | 'method',
  method: string
) {
  const norm = normalizePaymentMethodKey(method) || method;
  const spaced = method.replace(/_/g, ' ');
  const variants = Array.from(new Set([method, norm, spaced, method.toLowerCase()]));
  return {
    OR: variants.map((value) => ({
      [field]: { equals: value, mode: 'insensitive' as const },
    })),
  };
}

function decimalSum(value: unknown): number {
  return Number(value || 0);
}

export interface BuildBankLedgerParams {
  method: PaymentMethodValue;
  regionId: string | null | undefined;
  startDate: Date;
  endDate: Date;
}

/**
 * Build IN/OUT ledger entries for one wallet within a date range.
 * Shared by Financial → Banks/[method] and Reports → Cash Closing.
 */
export async function buildBankLedgerEntries(
  params: BuildBankLedgerParams
): Promise<BankLedgerEntry[]> {
  const { method, regionId, startDate, endDate } = params;
  const regionScope = regionScopedWhere(regionId);
  const txRegionScope = regionId ? { regionId } : {};

  const [
    b2bPaidSales,
    b2bPayments,
    b2cTxs,
    looseGasSales,
    vendorPayments,
    officeExpenses,
    personalExpenses,
    salaryPayments,
    bankMovements,
  ] = await Promise.all([
    prisma.b2BTransaction.findMany({
      where: {
        date: { gte: startDate, lte: endDate },
        voided: false,
        transactionType: 'SALE',
        paidAmount: { gt: 0 },
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...txRegionScope,
      },
      select: {
        id: true,
        billSno: true,
        date: true,
        time: true,
        paidAmount: true,
        totalAmount: true,
        paymentReference: true,
        notes: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
        customer: { select: { name: true } },
        users: {
          select: { name: true, firstName: true, lastName: true, email: true },
        },
        items: {
          select: {
            productName: true,
            quantity: true,
            totalPrice: true,
            cylinderType: true,
            cylinderVariantKey: true,
          },
        },
      },
      orderBy: { date: 'desc' },
    }),
    prisma.b2BTransaction.findMany({
      where: {
        date: { gte: startDate, lte: endDate },
        voided: false,
        transactionType: 'PAYMENT',
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...txRegionScope,
      },
      select: {
        id: true,
        billSno: true,
        date: true,
        time: true,
        paidAmount: true,
        totalAmount: true,
        paymentReference: true,
        notes: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
        customer: { select: { name: true } },
        users: {
          select: { name: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { date: 'desc' },
    }),
    prisma.b2CTransaction.findMany({
      where: {
        date: { gte: startDate, lte: endDate },
        voided: false,
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...txRegionScope,
      },
      select: {
        id: true,
        billSno: true,
        date: true,
        time: true,
        finalAmount: true,
        totalAmount: true,
        deliveryCharges: true,
        discountAmount: true,
        paymentMethod: true,
        notes: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
        customer: { select: { name: true } },
        gasItems: {
          select: {
            cylinderType: true,
            cylinderVariantKey: true,
            quantity: true,
            totalPrice: true,
          },
        },
        accessoryItems: {
          select: {
            productName: true,
            quantity: true,
            totalPrice: true,
          },
        },
        securityItems: {
          select: {
            cylinderType: true,
            cylinderVariantKey: true,
            quantity: true,
            totalPrice: true,
            isReturn: true,
          },
        },
      },
      orderBy: { date: 'desc' },
    }),
    safeLedgerQuery(
      'loose_gas_sales.entries',
      () =>
        prisma.looseGasSale.findMany({
          where: {
            date: { gte: startDate, lte: endDate },
            voided: false,
            ...stringPaymentMethodWhere('paymentMethod', method),
            ...txRegionScope,
          },
          select: {
            id: true,
            billSno: true,
            date: true,
            time: true,
            customerName: true,
            quantityKg: true,
            pricePerKg: true,
            deliveryCharges: true,
            totalAmount: true,
            paymentMethod: true,
            notes: true,
            createdBy: true,
            regionId: true,
            region: { select: { id: true, name: true } },
          },
          orderBy: { date: 'desc' },
        }),
      []
    ),
    prisma.vendorPayment.findMany({
      where: {
        paymentDate: { gte: startDate, lte: endDate },
        status: 'COMPLETED',
        ...vendorNonDiscountPaymentWhere(),
        ...stringPaymentMethodWhere('method', method),
        ...txRegionScope,
      },
      select: {
        id: true,
        amount: true,
        paymentDate: true,
        createdAt: true,
        reference: true,
        description: true,
        method: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
        createdByUser: {
          select: { name: true, firstName: true, lastName: true, email: true },
        },
        vendor: { select: { companyName: true, contactPerson: true } },
        purchaseBatch: { select: { notes: true } },
      },
      orderBy: { paymentDate: 'desc' },
    }),
    prisma.officeExpense.findMany({
      where: {
        expenseDate: { gte: startDate, lte: endDate },
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...regionScope,
      },
      select: {
        id: true,
        type: true,
        amount: true,
        description: true,
        expenseDate: true,
        createdAt: true,
        paymentMethod: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
      },
      orderBy: { expenseDate: 'desc' },
    }),
    prisma.personalExpense.findMany({
      where: {
        expenseDate: { gte: startDate, lte: endDate },
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...regionScope,
      },
      select: {
        id: true,
        amount: true,
        description: true,
        expenseDate: true,
        createdAt: true,
        paymentMethod: true,
        createdBy: true,
        regionId: true,
        region: { select: { id: true, name: true } },
      },
      orderBy: { expenseDate: 'desc' },
    }),
    safeLedgerQuery(
      'salary_records',
      () =>
        prisma.salaryRecord.findMany({
          where: {
            paidDate: { gte: startDate, lte: endDate },
            ...stringPaymentMethodWhere('paymentMethod', method),
            ...regionScope,
          },
          select: {
            id: true,
            amount: true,
            month: true,
            year: true,
            paidDate: true,
            createdAt: true,
            paymentMethod: true,
            notes: true,
            createdBy: true,
            regionId: true,
            region: { select: { id: true, name: true } },
            user: {
              select: { name: true, firstName: true, lastName: true, email: true },
            },
          },
          orderBy: { paidDate: 'desc' },
        }),
      []
    ),
    safeLedgerQuery(
      'bank_movements',
      () =>
        prisma.bankMovement.findMany({
          where: {
            movementDate: { gte: startDate, lte: endDate },
            OR: [
              { AND: [{ type: 'DEPOSIT' }, stringPaymentMethodWhere('toMethod', method)] },
              {
                AND: [
                  { type: 'TRANSFER' },
                  {
                    OR: [
                      stringPaymentMethodWhere('fromMethod', method),
                      stringPaymentMethodWhere('toMethod', method),
                    ],
                  },
                ],
              },
              {
                AND: [
                  { type: 'WITHDRAWAL' },
                  stringPaymentMethodWhere('fromMethod', method),
                ],
              },
            ],
            ...regionScope,
          },
          select: {
            id: true,
            type: true,
            fromMethod: true,
            toMethod: true,
            amount: true,
            movementDate: true,
            createdAt: true,
            notes: true,
            createdBy: true,
            regionId: true,
            region: { select: { id: true, name: true } },
            createdByUser: {
              select: { name: true, firstName: true, lastName: true, email: true },
            },
          },
          orderBy: { movementDate: 'desc' },
        }),
      []
    ),
  ]);

  const creatorIds = new Set<string>();
  for (const tx of b2cTxs) {
    if (tx.createdBy) creatorIds.add(tx.createdBy);
  }
  for (const sale of looseGasSales) {
    if (sale.createdBy) creatorIds.add(sale.createdBy);
  }
  for (const expense of officeExpenses) {
    if (expense.createdBy) creatorIds.add(expense.createdBy);
  }
  for (const expense of personalExpenses) {
    if (expense.createdBy) creatorIds.add(expense.createdBy);
  }
  for (const salary of salaryPayments) {
    if (salary.createdBy) creatorIds.add(salary.createdBy);
  }

  const users =
    creatorIds.size > 0
      ? await prisma.user.findMany({
        where: { id: { in: Array.from(creatorIds) } },
        select: {
          id: true,
          name: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      })
      : [];
  const userNameById = new Map(
    users.map((u) => [u.id, userDisplayName(u) || u.id] as const)
  );

  const cylinderTypesUsed = new Set<string>();
  for (const tx of b2bPaidSales) {
    for (const item of tx.items) {
      if (item.cylinderType) cylinderTypesUsed.add(item.cylinderType);
    }
  }
  for (const tx of b2cTxs) {
    for (const item of tx.gasItems) {
      if (item.cylinderType) cylinderTypesUsed.add(item.cylinderType);
    }
    for (const item of tx.securityItems) {
      if (item.cylinderType) cylinderTypesUsed.add(item.cylinderType);
    }
  }

  const cylinderTypeMap = new Map<
    string,
    { typeName: string | null; capacity: number | null }
  >();
  if (cylinderTypesUsed.size > 0) {
    const samples = await prisma.cylinder.findMany({
      where: {
        cylinderType: { in: Array.from(cylinderTypesUsed) },
        ...regionScope,
      },
      select: { cylinderType: true, typeName: true, capacity: true },
      distinct: ['cylinderType'],
    });
    for (const s of samples) {
      if (!cylinderTypeMap.has(s.cylinderType)) {
        cylinderTypeMap.set(s.cylinderType, {
          typeName: s.typeName,
          capacity: s.capacity != null ? Number(s.capacity) : null,
        });
      }
    }
  }

  const entries: BankLedgerEntry[] = [];

  for (const tx of b2bPaidSales) {
    const amount = Number(tx.paidAmount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(tx.time, tx.date);
    const parts = formatLedgerDateParts(when);
    entries.push({
      id: `b2b-sale-${tx.id}`,
      source: 'B2B_SALE',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2B_SALE,
      direction: 'IN',
      amount,
      ...parts,
      partyName: tx.customer.name,
      partyType: 'B2B Customer',
      recordedBy: userDisplayName(tx.users),
      regionId: tx.regionId || null,
      regionName: tx.region?.name || null,
      details: summarizeLineItems(
        tx.items.map((item) => ({
          name: item.cylinderType
            ? formatB2bItemCylinderLabel(item, cylinderTypeMap)
            : item.productName || 'Item',
          quantity: Number(item.quantity),
          totalPrice: Number(item.totalPrice),
        }))
      ),
      reference: tx.paymentReference || tx.billSno || null,
      notes: tx.notes,
      typeDetail: 'Sale (paid at counter)',
    });
  }

  for (const tx of b2bPayments) {
    const amount = Number(tx.paidAmount != null ? tx.paidAmount : tx.totalAmount) || 0;
    if (!amount) continue;
    const when = coalesceEventDate(tx.time, tx.date);
    const parts = formatLedgerDateParts(when);
    entries.push({
      id: `b2b-pay-${tx.id}`,
      source: 'B2B_PAYMENT',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2B_PAYMENT,
      direction: 'IN',
      amount,
      ...parts,
      partyName: tx.customer.name,
      partyType: 'B2B Customer',
      recordedBy: userDisplayName(tx.users),
      regionId: tx.regionId || null,
      regionName: tx.region?.name || null,
      details: 'Ledger payment received',
      reference: tx.paymentReference || tx.billSno || null,
      notes: tx.notes,
      typeDetail: 'Payment received',
    });
  }

  for (const tx of b2cTxs) {
    if (!matchesMethod(tx.paymentMethod, method)) continue;
    const when = coalesceEventDate(tx.time, tx.date);
    const parts = formatLedgerDateParts(when);

    const returnItems = tx.securityItems.filter((item) => item.isReturn);
    const depositItems = tx.securityItems.filter((item) => !item.isReturn);
    const returnAmount = returnItems.reduce((sum, item) => sum + Number(item.totalPrice || 0), 0);
    const gasAmount = tx.gasItems.reduce((sum, item) => sum + Number(item.totalPrice || 0), 0);
    const accAmount = tx.accessoryItems.reduce((sum, item) => sum + Number(item.totalPrice || 0), 0);
    const depositAmount = depositItems.reduce((sum, item) => sum + Number(item.totalPrice || 0), 0);
    const deliveryAmount = Number(tx.deliveryCharges || 0);
    const salesAmount = Math.max(
      0,
      gasAmount + accAmount + deliveryAmount - billDiscountAmount(tx.discountAmount)
    );

    const hasSales = salesAmount > 0;
    const hasDeposit = depositAmount > 0;
    const hasReturn = returnAmount > 0;

    const returnLineItems = returnItems.map((item) => ({
      name: `Returned: ${formatB2bItemCylinderLabel(item, cylinderTypeMap)}`,
      quantity: item.quantity,
      totalPrice: Number(item.totalPrice),
    }));

    const depositLineItems = depositItems.map((item) => ({
      name: `Security ${formatB2bItemCylinderLabel(item, cylinderTypeMap)}`,
      quantity: item.quantity,
      totalPrice: Number(item.totalPrice),
    }));

    const salesLineItems = [
      ...tx.gasItems.map((item) => ({
        name: formatB2bItemCylinderLabel(item, cylinderTypeMap),
        quantity: item.quantity,
        totalPrice: Number(item.totalPrice),
      })),
      ...tx.accessoryItems.map((item) => ({
        name: item.productName,
        quantity: item.quantity,
        totalPrice: Number(item.totalPrice),
      })),
    ];

    const isMixed = (hasSales && hasDeposit) || (hasReturn && (hasSales || hasDeposit));

    // 1. Sales inflow (gas, accessories, delivery)
    if (hasSales) {
      entries.push({
        id: isMixed ? `b2c-${tx.id}-sale` : `b2c-${tx.id}`,
        source: 'B2C_SALE',
        sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2C_SALE,
        direction: 'IN',
        amount: salesAmount,
        ...parts,
        partyName: tx.customer.name,
        partyType: 'B2C Customer',
        recordedBy: userNameById.get(tx.createdBy) || null,
        regionId: tx.regionId || null,
        regionName: tx.region?.name || null,
        details: summarizeLineItems(salesLineItems),
        reference: tx.billSno || null,
        notes: tx.notes,
        typeDetail: 'B2C sale / collection',
      });
    }

    // 2. Security deposit inflow
    if (hasDeposit) {
      entries.push({
        id: isMixed ? `b2c-${tx.id}-deposit` : `b2c-${tx.id}`,
        source: 'B2C_DEPOSIT',
        sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2C_DEPOSIT,
        direction: 'IN',
        amount: depositAmount,
        ...parts,
        partyName: tx.customer.name,
        partyType: 'B2C Customer',
        recordedBy: userNameById.get(tx.createdBy) || null,
        regionId: tx.regionId || null,
        regionName: tx.region?.name || null,
        details: summarizeLineItems(depositLineItems),
        reference: tx.billSno || null,
        notes: tx.notes,
        typeDetail: 'B2C security deposit',
      });
    }

    // 3. Security return refund outflow
    if (hasReturn) {
      entries.push({
        id: isMixed ? `b2c-${tx.id}-out` : `b2c-${tx.id}`,
        source: 'B2C_RETURN',
        sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2C_RETURN || 'B2C Return',
        direction: 'OUT',
        amount: returnAmount,
        ...parts,
        partyName: tx.customer.name,
        partyType: 'B2C Customer',
        recordedBy: userNameById.get(tx.createdBy) || null,
        regionId: tx.regionId || null,
        regionName: tx.region?.name || null,
        details: summarizeLineItems(returnLineItems),
        reference: tx.billSno || null,
        notes: tx.notes,
        typeDetail: 'Security return refund',
      });
    }

    // Fallback for edge cases with no explicit items but finalAmount > 0
    if (!hasSales && !hasDeposit && !hasReturn) {
      const fallbackAmount = Number(tx.finalAmount || tx.totalAmount || 0);
      if (fallbackAmount > 0) {
        entries.push({
          id: `b2c-${tx.id}`,
          source: 'B2C_SALE',
          sourceLabel: BANK_LEDGER_SOURCE_LABELS.B2C_SALE,
          direction: 'IN',
          amount: fallbackAmount,
          ...parts,
          partyName: tx.customer.name,
          partyType: 'B2C Customer',
          recordedBy: userNameById.get(tx.createdBy) || null,
          regionId: tx.regionId || null,
          regionName: tx.region?.name || null,
          details: 'B2C transaction',
          reference: tx.billSno || null,
          notes: tx.notes,
          typeDetail: 'B2C sale / collection',
        });
      }
    }
  }

  for (const sale of looseGasSales) {
    if (!matchesMethod(sale.paymentMethod, method)) continue;
    const amount = Number(sale.totalAmount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(sale.time, sale.date);
    const parts = formatLedgerDateParts(when);
    entries.push({
      id: `loose-gas-${sale.id}`,
      source: 'LOOSE_GAS_SALE',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.LOOSE_GAS_SALE,
      direction: 'IN',
      amount,
      ...parts,
      partyName: sale.customerName || 'Walk-in Customer',
      partyType: 'Walk-in Customer',
      recordedBy: userNameById.get(sale.createdBy) || null,
      regionId: sale.regionId || null,
      regionName: sale.region?.name || null,
      details: `${formatLooseGasKg(Number(sale.quantityKg))}kg loose gas @ Rs ${Number(sale.pricePerKg).toLocaleString()}/kg${Number(sale.deliveryCharges || 0) > 0 ? ` + Rs ${Math.round(Number(sale.deliveryCharges)).toLocaleString()} delivery` : ''}`,
      reference: sale.billSno ? `Bill #${sale.billSno}` : null,
      notes: sale.notes,
      typeDetail: 'Loose gas sale (kg)',
    });
  }

  for (const payment of vendorPayments) {
    const amount = Number(payment.amount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(payment.paymentDate, payment.createdAt);
    const parts = formatLedgerDateParts(when);
    entries.push({
      id: `vendor-${payment.id}`,
      source: 'VENDOR_PAYMENT',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.VENDOR_PAYMENT,
      direction: 'OUT',
      amount,
      ...parts,
      partyName: payment.vendor.companyName,
      partyType: 'Vendor',
      recordedBy:
        userDisplayName(payment.createdByUser) ||
        (payment.createdBy ? userNameById.get(payment.createdBy) || null : null),
      regionId: payment.regionId || null,
      regionName: payment.region?.name || null,
      details:
        payment.description ||
        (payment.vendor.contactPerson
          ? `Paid to ${payment.vendor.contactPerson}`
          : 'Vendor payment'),
      reference: payment.reference || payment.purchaseBatch?.notes || null,
      notes: payment.purchaseBatch?.notes || payment.description,
      typeDetail: 'Vendor payment',
    });
  }

  for (const expense of officeExpenses) {
    if (!matchesMethod(expense.paymentMethod, method)) continue;
    const amount = Number(expense.amount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(expense.expenseDate, expense.createdAt);
    const parts = formatLedgerDateParts(when);
    const isVehicle = expense.type === 'VEHICLE';
    const isRent = expense.type === 'RENT';
    const source: BankLedgerSource = isVehicle
      ? 'VEHICLE_EXPENSE'
      : isRent
        ? 'OFFICE_RENT'
        : 'OFFICE_EXPENSE';
    const sourceLabel = BANK_LEDGER_SOURCE_LABELS[source];
    const typeLabel =
      isRent
        ? 'Office Rent'
        : isVehicle
          ? 'Vehicle Expense'
          : 'Daily Expense';
    const partyName = isVehicle ? 'Vehicle' : isRent ? 'Office Rent' : 'Office';
    const partyType: BankLedgerEntry['partyType'] = isVehicle ? 'Vehicle' : 'Office';
    entries.push({
      id: `expense-${expense.id}`,
      source,
      sourceLabel,
      direction: 'OUT',
      amount,
      ...parts,
      partyName,
      partyType,
      recordedBy: userNameById.get(expense.createdBy) || null,
      regionId: expense.regionId || null,
      regionName: expense.region?.name || null,
      details: expense.description || typeLabel,
      reference: null,
      notes: expense.description,
      typeDetail: typeLabel,
    });
  }

  for (const expense of personalExpenses) {
    if (!matchesMethod(expense.paymentMethod, method)) continue;
    const amount = Number(expense.amount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(expense.expenseDate, expense.createdAt);
    const parts = formatLedgerDateParts(when);
    entries.push({
      id: `personal-expense-${expense.id}`,
      source: 'PERSONAL_EXPENSE',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.PERSONAL_EXPENSE,
      direction: 'OUT',
      amount,
      ...parts,
      partyName: 'Personal',
      partyType: 'Personal',
      recordedBy: userNameById.get(expense.createdBy) || null,
      regionId: expense.regionId || null,
      regionName: expense.region?.name || null,
      details: expense.description || 'Personal Expense',
      reference: null,
      notes: expense.description,
      typeDetail: 'Personal Expense',
    });
  }

  for (const salary of salaryPayments) {
    if (!matchesMethod(salary.paymentMethod, method)) continue;
    const amount = Number(salary.amount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(salary.paidDate, salary.createdAt);
    const parts = formatLedgerDateParts(when);
    const employeeName = userDisplayName(salary.user) || 'Employee';
    const monthLabel = new Date(salary.year, salary.month - 1, 1).toLocaleDateString('en-PK', {
      month: 'long',
      year: 'numeric',
    });
    entries.push({
      id: `salary-${salary.id}`,
      source: 'SALARY_PAYMENT',
      sourceLabel: BANK_LEDGER_SOURCE_LABELS.SALARY_PAYMENT,
      direction: 'OUT',
      amount,
      ...parts,
      partyName: employeeName,
      partyType: 'Employee',
      recordedBy: userNameById.get(salary.createdBy) || null,
      regionId: salary.regionId || null,
      regionName: salary.region?.name || null,
      details: `Salary for ${monthLabel}`,
      reference: null,
      notes: salary.notes,
      typeDetail: 'Employee salary',
    });
  }

  for (const movement of bankMovements) {
    const amount = Number(movement.amount || 0);
    if (!amount) continue;
    const when = coalesceEventDate(movement.movementDate, movement.createdAt);
    const parts = formatLedgerDateParts(when);
    const recordedBy =
      userDisplayName(movement.createdByUser) ||
      userNameById.get(movement.createdBy) ||
      null;

    if (movement.type === 'DEPOSIT' && matchesMethod(movement.toMethod, method)) {
      const isCapitalDeposit = isOwnerCapitalNote(movement.notes);
      const cleanNote = stripEquityTag(movement.notes);
      entries.push({
        id: `deposit-${movement.id}`,
        source: 'BANK_DEPOSIT',
        sourceLabel: BANK_LEDGER_SOURCE_LABELS.BANK_DEPOSIT,
        direction: 'IN',
        amount,
        ...parts,
        partyName: formatPaymentMethodLabel(method),
        partyType: 'Bank',
        recordedBy,
        regionId: movement.regionId || null,
        regionName: movement.region?.name || null,
        details: cleanNote || (isCapitalDeposit ? 'Owner Capital Put In' : 'Manual deposit'),
        reference: null,
        notes: cleanNote || null,
        typeDetail: isCapitalDeposit ? 'Owner capital put into wallet' : 'Add amount to bank',
      });
      continue;
    }

    if (movement.type === 'TRANSFER') {
      if (matchesMethod(movement.fromMethod, method)) {
        entries.push({
          id: `transfer-out-${movement.id}`,
          source: 'BANK_TRANSFER_OUT',
          sourceLabel: BANK_LEDGER_SOURCE_LABELS.BANK_TRANSFER_OUT,
          direction: 'OUT',
          amount,
          ...parts,
          partyName: formatPaymentMethodLabel(movement.toMethod),
          partyType: 'Bank',
          recordedBy,
          regionId: movement.regionId || null,
          regionName: movement.region?.name || null,
          details:
            movement.notes ||
            `Moved to ${formatPaymentMethodLabel(movement.toMethod)}`,
          reference: null,
          notes: movement.notes,
          typeDetail: `Transfer → ${formatPaymentMethodLabel(movement.toMethod)}`,
        });
      }
      if (matchesMethod(movement.toMethod, method)) {
        entries.push({
          id: `transfer-in-${movement.id}`,
          source: 'BANK_TRANSFER_IN',
          sourceLabel: BANK_LEDGER_SOURCE_LABELS.BANK_TRANSFER_IN,
          direction: 'IN',
          amount,
          ...parts,
          partyName: formatPaymentMethodLabel(movement.fromMethod),
          partyType: 'Bank',
          recordedBy,
          regionId: movement.regionId || null,
          regionName: movement.region?.name || null,
          details:
            movement.notes ||
            `Received from ${formatPaymentMethodLabel(movement.fromMethod)}`,
          reference: null,
          notes: movement.notes,
          typeDetail: `Transfer ← ${formatPaymentMethodLabel(movement.fromMethod)}`,
        });
      }
      continue;
    }

    if (movement.type === 'WITHDRAWAL' && matchesMethod(movement.fromMethod, method)) {
      const isOwnerWithdrawal = isOwnerDrawingNote(movement.notes);
      const cleanNote = stripEquityTag(movement.notes);
      entries.push({
        id: `withdrawal-${movement.id}`,
        source: 'BANK_WITHDRAWAL',
        sourceLabel: BANK_LEDGER_SOURCE_LABELS.BANK_WITHDRAWAL,
        direction: 'OUT',
        amount,
        ...parts,
        partyName: formatPaymentMethodLabel(method),
        partyType: 'Bank',
        recordedBy,
        regionId: movement.regionId || null,
        regionName: movement.region?.name || null,
        details: cleanNote || (isOwnerWithdrawal ? 'Owner Drawing' : 'Withdrawn from wallet'),
        reference: null,
        notes: cleanNote || null,
        typeDetail: isOwnerWithdrawal ? 'Owner drawing from wallet' : 'Withdraw from wallet',
      });
    }
  }

  entries.sort(
    (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()
  );

  return entries;
}

export function summarizeLedgerEntries(entries: BankLedgerEntry[]) {
  const totalIn = entries
    .filter((e) => e.direction === 'IN')
    .reduce((sum, e) => sum + e.amount, 0);
  const totalOut = entries
    .filter((e) => e.direction === 'OUT')
    .reduce((sum, e) => sum + e.amount, 0);
  return {
    totalIn,
    totalOut,
    net: totalIn - totalOut,
    recordCount: entries.length,
    inflowCount: entries.filter((e) => e.direction === 'IN').length,
    outflowCount: entries.filter((e) => e.direction === 'OUT').length,
  };
}

/**
 * Compute opening net balance before `beforeDate` across ALL active wallets simultaneously
 * in a single parallel batch of aggregate queries, rather than querying wallet-by-wallet.
 * This reduces database queries by ~85% to protect free DB quota.
 */
export async function getAllWalletsOpeningNets(params: {
  regionId: string | null | undefined;
  beforeDate: Date;
  wallets?: BankWalletOption[];
}): Promise<Record<string, number>> {
  const earliest = new Date(2000, 0, 1);
  const { regionId, beforeDate, wallets } = params;
  if (beforeDate.getTime() <= earliest.getTime()) {
    return emptyPaymentMethodTotals(wallets ? wallets.map((w) => w.code) : undefined);
  }

  const regionScope = regionScopedWhere(regionId);
  const txRegionScope = regionId ? { regionId } : {};
  const dateFilter = { gte: earliest, lt: beforeDate };

  const [
    b2bPaidSales,
    b2bPaymentWithPaid,
    b2bPaymentFallback,
    b2cPayments,
    b2cReturns,
    looseGasSalesOpening,
    vendorPayments,
    officeExpensesByMethod,
    personalExpensesByMethod,
    salaryPaymentsByMethod,
    bankMovements,
  ] = await Promise.all([
    prisma.b2BTransaction.groupBy({
      by: ['paymentMethod'],
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'SALE',
        paidAmount: { gt: 0 },
        paymentMethod: { not: null },
        ...txRegionScope,
      },
      _sum: { paidAmount: true },
    }),
    prisma.b2BTransaction.groupBy({
      by: ['paymentMethod'],
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'PAYMENT',
        paymentMethod: { not: null },
        paidAmount: { not: null },
        ...txRegionScope,
      },
      _sum: { paidAmount: true },
    }),
    prisma.b2BTransaction.groupBy({
      by: ['paymentMethod'],
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'PAYMENT',
        paymentMethod: { not: null },
        paidAmount: null,
        ...txRegionScope,
      },
      _sum: { totalAmount: true },
    }),
    safeLedgerQuery(
      'b2c_transactions.groupedTotals',
      () =>
        prisma.$queryRaw<Array<{ method: string | null; amount: unknown }>>`
          SELECT
            t."paymentMethod" AS method,
            COALESCE(SUM(
              CASE
                WHEN EXISTS (SELECT 1 FROM b2c_transaction_gas_items WHERE "transactionId" = t.id)
                  OR EXISTS (SELECT 1 FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id)
                  OR EXISTS (SELECT 1 FROM b2c_transaction_security_items WHERE "transactionId" = t.id)
                THEN (
                  COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_gas_items WHERE "transactionId" = t.id), 0) +
                  COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id), 0) +
                  COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = false), 0) +
                  COALESCE(t."deliveryCharges", 0) - COALESCE(t."discountAmount", 0)
                )
                ELSE (
                  CASE
                    WHEN t."finalAmount" IS NOT NULL AND t."finalAmount" <> 0 THEN t."finalAmount"
                    ELSE t."totalAmount"
                  END
                )
              END
            ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${earliest}
            AND t.date < ${beforeDate}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
            AND t."paymentMethod" IS NOT NULL
          GROUP BY t."paymentMethod"
        `,
      []
    ),
    safeLedgerQuery(
      'b2c_transactions.groupedReturns',
      () =>
        prisma.$queryRaw<Array<{ method: string | null; amount: unknown }>>`
          SELECT
            t."paymentMethod" AS method,
            COALESCE(SUM(
              COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = true), 0)
            ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${earliest}
            AND t.date < ${beforeDate}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
            AND t."paymentMethod" IS NOT NULL
          GROUP BY t."paymentMethod"
        `,
      []
    ),
    safeLedgerQuery(
      'loose_gas_sales.opening',
      () =>
        prisma.looseGasSale.groupBy({
          by: ['paymentMethod'],
          where: {
            date: dateFilter,
            voided: false,
            ...txRegionScope,
          },
          _sum: { totalAmount: true },
        }),
      []
    ),
    prisma.vendorPayment.groupBy({
      by: ['method'],
      where: {
        paymentDate: dateFilter,
        status: 'COMPLETED',
        ...vendorNonDiscountPaymentWhere(),
        ...txRegionScope,
      },
      _sum: { amount: true },
    }),
    prisma.officeExpense.groupBy({
      by: ['paymentMethod'],
      where: {
        expenseDate: dateFilter,
        ...regionScope,
      },
      _sum: { amount: true },
    }),
    prisma.personalExpense.groupBy({
      by: ['paymentMethod'],
      where: {
        expenseDate: dateFilter,
        ...regionScope,
      },
      _sum: { amount: true },
    }),
    safeLedgerQuery(
      'salary_records.groupBy',
      async (): Promise<Array<{ paymentMethod: string; _sum: { amount: number | null } }>> => {
        const res = await prisma.salaryRecord.groupBy({
          by: ['paymentMethod'],
          where: {
            paidDate: dateFilter,
            ...regionScope,
          },
          _sum: { amount: true },
        });
        return res as Array<{ paymentMethod: string; _sum: { amount: number | null } }>;
      },
      []
    ),
    safeLedgerQuery(
      'bank_movements.findMany',
      () =>
        prisma.bankMovement.findMany({
          where: {
            movementDate: dateFilter,
            ...regionScope,
          },
          select: {
            type: true,
            fromMethod: true,
            toMethod: true,
            amount: true,
          },
        }),
      [] as Array<{ type: string; fromMethod: string | null; toMethod: string | null; amount: unknown }>
    ),
  ]);

  const movementCollections: { method: string | null; amount: number }[] = [];
  const movementDeductions: { method: string | null; amount: number }[] = [];
  for (const movement of bankMovements) {
    const amount = Number(movement.amount || 0);
    if (!amount) continue;
    if (movement.type === 'DEPOSIT') {
      movementCollections.push({ method: movement.toMethod, amount });
    } else if (movement.type === 'TRANSFER') {
      movementDeductions.push({ method: movement.fromMethod, amount });
      movementCollections.push({ method: movement.toMethod, amount });
    } else if (movement.type === 'WITHDRAWAL') {
      movementDeductions.push({ method: movement.fromMethod, amount });
    }
  }

  return buildPaymentMethodTotals({
    collections: [
      ...b2bPaidSales.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.paidAmount || 0),
      })),
      ...b2bPaymentWithPaid.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.paidAmount || 0),
      })),
      ...b2bPaymentFallback.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.totalAmount || 0),
      })),
      ...b2cPayments.map((row) => ({
        method: row.method,
        amount: Number(row.amount || 0),
      })),
      ...looseGasSalesOpening.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.totalAmount || 0),
      })),
      ...movementCollections,
    ],
    deductions: [
      ...vendorPayments.map((row) => ({
        method: row.method,
        amount: Number(row._sum?.amount || 0),
      })),
      ...officeExpensesByMethod.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.amount || 0),
      })),
      ...personalExpensesByMethod.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.amount || 0),
      })),
      ...salaryPaymentsByMethod.map((row) => ({
        method: row.paymentMethod,
        amount: Number(row._sum?.amount || 0),
      })),
      ...b2cReturns.map((row) => ({
        method: row.method,
        amount: Number(row.amount || 0),
      })),
      ...movementDeductions,
    ],
    wallets,
  });
}

/** Net wallet balance for all activity strictly before `beforeDate`. */
export async function getBankLedgerOpeningNet(params: {
  method: PaymentMethodValue;
  regionId: string | null | undefined;
  beforeDate: Date;
}): Promise<number> {
  const earliest = new Date(2000, 0, 1);
  const { method, regionId, beforeDate } = params;
  if (beforeDate.getTime() <= earliest.getTime()) return 0;

  const { net } = await sumBankLedgerInOut({
    method,
    regionId,
    startDate: earliest,
    endDate: beforeDate,
    endExclusive: true,
  });
  return net;
}

/**
 * Period IN/OUT totals for one wallet — same inclusion rules as
 * `buildBankLedgerEntries` / opening net, but SUM in SQL (no row hydrate).
 */
export async function sumBankLedgerInOut(params: {
  method: PaymentMethodValue;
  regionId: string | null | undefined;
  startDate: Date;
  endDate: Date;
  /** When true, use date < endDate (opening net). Default: date <= endDate. */
  endExclusive?: boolean;
}): Promise<{ totalIn: number; totalOut: number; net: number }> {
  const { method, regionId, startDate, endDate, endExclusive = false } = params;
  const regionScope = regionScopedWhere(regionId);
  const txRegionScope = regionId ? { regionId } : {};
  const dateFilter = endExclusive
    ? ({ gte: startDate, lt: endDate } as const)
    : ({ gte: startDate, lte: endDate } as const);
  const methodText = stringPaymentMethodWhere('paymentMethod', method);
  const normMethod = normalizePaymentMethodKey(method) || method;

  const [
    b2bSalesPaid,
    b2bPaymentsWithPaid,
    b2bPaymentsFallback,
    b2cIn,
    b2cOut,
    looseGasIn,
    vendorOut,
    expenseOut,
    personalExpenseOut,
    salaryOut,
    depositsIn,
    transfersIn,
    transfersOut,
    withdrawalsOut,
  ] = await Promise.all([
    prisma.b2BTransaction.aggregate({
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'SALE',
        paidAmount: { gt: 0 },
        ...stringPaymentMethodWhere('paymentMethod', method),
        ...txRegionScope,
      },
      _sum: { paidAmount: true },
    }),
    prisma.b2BTransaction.aggregate({
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'PAYMENT',
        ...stringPaymentMethodWhere('paymentMethod', method),
        paidAmount: { not: null },
        ...txRegionScope,
      },
      _sum: { paidAmount: true },
    }),
    prisma.b2BTransaction.aggregate({
      where: {
        date: dateFilter,
        voided: false,
        transactionType: 'PAYMENT',
        ...stringPaymentMethodWhere('paymentMethod', method),
        paidAmount: null,
        ...txRegionScope,
      },
      _sum: { totalAmount: true },
    }),
    endExclusive
      ? prisma.$queryRaw<Array<{ amount: unknown }>>`
          SELECT COALESCE(SUM(
            CASE
              WHEN EXISTS (SELECT 1 FROM b2c_transaction_gas_items WHERE "transactionId" = t.id)
                OR EXISTS (SELECT 1 FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id)
                OR EXISTS (SELECT 1 FROM b2c_transaction_security_items WHERE "transactionId" = t.id)
              THEN (
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_gas_items WHERE "transactionId" = t.id), 0) +
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id), 0) +
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = false), 0) +
                COALESCE(t."deliveryCharges", 0) - COALESCE(t."discountAmount", 0)
              )
              ELSE (
                CASE
                  WHEN t."finalAmount" IS NOT NULL AND t."finalAmount" <> 0 THEN t."finalAmount"
                  ELSE t."totalAmount"
                END
              )
            END
          ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${startDate}
            AND t.date < ${endDate}
            AND UPPER(REPLACE(TRIM(t."paymentMethod"), ' ', '_')) = ${normMethod}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
        `
      : prisma.$queryRaw<Array<{ amount: unknown }>>`
          SELECT COALESCE(SUM(
            CASE
              WHEN EXISTS (SELECT 1 FROM b2c_transaction_gas_items WHERE "transactionId" = t.id)
                OR EXISTS (SELECT 1 FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id)
                OR EXISTS (SELECT 1 FROM b2c_transaction_security_items WHERE "transactionId" = t.id)
              THEN (
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_gas_items WHERE "transactionId" = t.id), 0) +
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_accessory_items WHERE "transactionId" = t.id), 0) +
                COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = false), 0) +
                COALESCE(t."deliveryCharges", 0) - COALESCE(t."discountAmount", 0)
              )
              ELSE (
                CASE
                  WHEN t."finalAmount" IS NOT NULL AND t."finalAmount" <> 0 THEN t."finalAmount"
                  ELSE t."totalAmount"
                END
              )
            END
          ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${startDate}
            AND t.date <= ${endDate}
            AND UPPER(REPLACE(TRIM(t."paymentMethod"), ' ', '_')) = ${normMethod}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
        `,
    endExclusive
      ? prisma.$queryRaw<Array<{ amount: unknown }>>`
          SELECT COALESCE(SUM(
            COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = true), 0)
          ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${startDate}
            AND t.date < ${endDate}
            AND UPPER(REPLACE(TRIM(t."paymentMethod"), ' ', '_')) = ${normMethod}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
        `
      : prisma.$queryRaw<Array<{ amount: unknown }>>`
          SELECT COALESCE(SUM(
            COALESCE((SELECT SUM("totalPrice") FROM b2c_transaction_security_items WHERE "transactionId" = t.id AND "isReturn" = true), 0)
          ), 0) AS amount
          FROM b2c_transactions t
          WHERE t.voided = false
            AND t.date >= ${startDate}
            AND t.date <= ${endDate}
            AND UPPER(REPLACE(TRIM(t."paymentMethod"), ' ', '_')) = ${normMethod}
            AND (${regionId ?? null}::text IS NULL OR t."regionId" = ${regionId ?? null})
        `,
    safeLedgerQuery(
      'loose_gas_sales.sumIn',
      () =>
        prisma.looseGasSale.aggregate({
          where: {
            date: dateFilter,
            voided: false,
            ...methodText,
            ...txRegionScope,
          },
          _sum: { totalAmount: true },
        }),
      { _sum: { totalAmount: null } }
    ),
    prisma.vendorPayment.aggregate({
      where: {
        paymentDate: dateFilter,
        status: 'COMPLETED',
        ...vendorNonDiscountPaymentWhere(),
        ...stringPaymentMethodWhere('method', method),
        ...txRegionScope,
      },
      _sum: { amount: true },
    }),
    prisma.officeExpense.aggregate({
      where: {
        expenseDate: dateFilter,
        ...methodText,
        ...regionScope,
      },
      _sum: { amount: true },
    }),
    prisma.personalExpense.aggregate({
      where: {
        expenseDate: dateFilter,
        ...methodText,
        ...regionScope,
      },
      _sum: { amount: true },
    }),
    safeLedgerQuery(
      'salary_records.aggregate',
      () =>
        prisma.salaryRecord.aggregate({
          where: {
            paidDate: dateFilter,
            ...methodText,
            ...regionScope,
          },
          _sum: { amount: true },
        }),
      { _sum: { amount: null } }
    ),
    safeLedgerQuery(
      'bank_movements.deposit',
      () =>
        prisma.bankMovement.aggregate({
          where: {
            movementDate: dateFilter,
            type: 'DEPOSIT',
            ...stringPaymentMethodWhere('toMethod', method),
            ...regionScope,
          },
          _sum: { amount: true },
        }),
      { _sum: { amount: null } }
    ),
    safeLedgerQuery(
      'bank_movements.transfer_in',
      () =>
        prisma.bankMovement.aggregate({
          where: {
            movementDate: dateFilter,
            type: 'TRANSFER',
            ...stringPaymentMethodWhere('toMethod', method),
            ...regionScope,
          },
          _sum: { amount: true },
        }),
      { _sum: { amount: null } }
    ),
    safeLedgerQuery(
      'bank_movements.transfer_out',
      () =>
        prisma.bankMovement.aggregate({
          where: {
            movementDate: dateFilter,
            type: 'TRANSFER',
            ...stringPaymentMethodWhere('fromMethod', method),
            ...regionScope,
          },
          _sum: { amount: true },
        }),
      { _sum: { amount: null } }
    ),
    safeLedgerQuery(
      'bank_movements.withdrawal',
      () =>
        prisma.bankMovement.aggregate({
          where: {
            movementDate: dateFilter,
            type: 'WITHDRAWAL',
            ...stringPaymentMethodWhere('fromMethod', method),
            ...regionScope,
          },
          _sum: { amount: true },
        }),
      { _sum: { amount: null } }
    ),
  ]);

  const totalIn =
    decimalSum(b2bSalesPaid._sum.paidAmount) +
    decimalSum(b2bPaymentsWithPaid._sum.paidAmount) +
    decimalSum(b2bPaymentsFallback._sum.totalAmount) +
    decimalSum(b2cIn[0]?.amount) +
    decimalSum(looseGasIn._sum.totalAmount) +
    decimalSum(depositsIn._sum.amount) +
    decimalSum(transfersIn._sum.amount);

  const totalOut =
    decimalSum(b2cOut[0]?.amount) +
    decimalSum(vendorOut._sum.amount) +
    decimalSum(expenseOut._sum.amount) +
    decimalSum(personalExpenseOut._sum.amount) +
    decimalSum(salaryOut._sum.amount) +
    decimalSum(transfersOut._sum.amount) +
    decimalSum(withdrawalsOut._sum.amount);

  return { totalIn, totalOut, net: totalIn - totalOut };
}
