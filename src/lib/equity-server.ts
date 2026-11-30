import { prisma } from '@/lib/db';
import {
  regionScopedWhere,
  regionScopedWhereIncludingLegacy,
} from '@/lib/region';
import { DEFAULT_WALLETS, type BankWalletOption } from '@/lib/payment-methods';
import { getAllWalletsOpeningNets } from '@/lib/bank-ledger-query';
import { calculateGasUnitCostFromPlant } from '@/lib/gas-profit';
import { userDisplayName } from '@/lib/bank-ledger';
import {
  EQUITY_CAPITAL_SETTINGS_PREFIX,
  calculateB2cGrossSecurityDeposits,
  calculateEquitySummary,
  isOwnerCapitalNote,
  isOwnerDrawingNote,
  roundWholeRupees,
  stripEquityTag,
  type CapitalSettingsEntry,
  type EquityCalculationResult,
} from '@/lib/equity-calc';

export interface EquityCapitalLedgerRow {
  id: string;
  source: 'BANK_MOVEMENT' | 'SETTINGS';
  settingsKey?: string;
  entryType: 'CAPITAL_INJECTION' | 'OWNER_DRAWING' | 'OPENING_CAPITAL' | 'HISTORICAL_DRAWING';
  amount: number;
  date: string;
  walletCode: string | null;
  walletName: string | null;
  notes: string;
  regionId: string | null;
  regionName: string | null;
  recordedBy: string | null;
}

export interface EquitySnapshotResponse {
  regionId: string | null;
  regionName: string;
  calculatedAt: string;
  latestPlantPrice118kg: number | null;
  latestGasPurchaseBase118kg: number | null;
  gasCostSource: 'LAST_GAS_PURCHASE' | 'PLANT_PRICE_FALLBACK';
  calculation: EquityCalculationResult;
  wallets: BankWalletOption[];
  capitalEntries: EquityCapitalLedgerRow[];
}

export function parseCapitalEntriesJson(raw: string | null | undefined): CapitalSettingsEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CapitalSettingsEntry =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        (item.type === 'OPENING_CAPITAL' || item.type === 'HISTORICAL_DRAWING') &&
        Number.isFinite(Number(item.amount)) &&
        Number(item.amount) > 0
    );
  } catch {
    return [];
  }
}

export async function getBusinessEquitySnapshot(
  regionId: string | null
): Promise<EquitySnapshotResponse> {
  const regionScope = regionScopedWhere(regionId);
  const customItemRegionScope = regionScopedWhereIncludingLegacy(regionId);

  const [
    activeRegion,
    allRegions,
    activeWalletsDoc,
    cylinders,
    plantPrices,
    gasPurchaseBatches,
    customItems,
    b2bCustomers,
    vendors,
    activeB2cHoldings,
    personalExpenseAgg,
    taggedMovements,
    settingsRows,
  ] = await Promise.all([
    regionId
      ? prisma.region.findUnique({
        where: { id: regionId },
        select: { id: true, name: true },
      })
      : Promise.resolve(null),
    prisma.region.findMany({
      select: { id: true, name: true },
    }),
    prisma.bankWallet.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.cylinder.findMany({
      where: regionScope,
      select: {
        id: true,
        cylinderType: true,
        capacity: true,
        currentStatus: true,
        purchasePrice: true,
        regionId: true,
      },
    }),
    prisma.dailyPlantPrice.findMany({
      where: regionId
        ? { OR: [{ regionId }, { regionId: null }] }
        : {},
      orderBy: [{ date: 'desc' }, { updatedAt: 'desc' }],
      select: {
        regionId: true,
        plantPrice118kg: true,
        date: true,
      },
    }),
    prisma.vendorPurchaseBatch.findMany({
      where: {
        category: 'GAS_PURCHASE',
        status: 'ACTIVE',
        undoneAt: null,
        basePricePer11_8kg: { gt: 0 },
        ...(regionId ? { OR: [{ regionId }, { regionId: null }] } : {}),
      },
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
      select: {
        regionId: true,
        basePricePer11_8kg: true,
      },
    }),
    prisma.customItem.findMany({
      where: {
        isActive: true,
        ...customItemRegionScope,
      },
      select: {
        id: true,
        name: true,
        type: true,
        totalCost: true,
        costPerPiece: true,
        quantity: true,
      },
    }),
    prisma.customer.findMany({
      where: {
        type: 'B2B',
        isActive: true,
        isArchived: false,
        ...regionScope,
      },
      select: {
        id: true,
        name: true,
        ledgerBalance: true,
      },
    }),
    prisma.vendor.findMany({
      where: {
        isActive: true,
        ...regionScope,
      },
      select: {
        id: true,
        companyName: true,
        purchase_entries: {
          where: { status: { not: 'CANCELLED' }, ...regionScope },
          select: { totalPrice: true },
        },
        payments: {
          where: { status: 'COMPLETED', ...regionScope },
          select: { amount: true },
        },
      },
    }),
    prisma.b2CCylinderHolding.findMany({
      where: {
        isReturned: false,
        ...(regionId ? { customer: { regionId } } : {}),
      },
      select: {
        securityAmount: true,
        quantity: true,
      },
    }),
    prisma.personalExpense.aggregate({
      where: regionScope,
      _sum: { amount: true },
    }),
    prisma.bankMovement.findMany({
      where: {
        ...regionScope,
        OR: [{ type: 'DEPOSIT' }, { type: 'WITHDRAWAL' }],
      },
      include: {
        createdByUser: {
          select: { name: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: [{ movementDate: 'desc' }, { createdAt: 'desc' }],
    }),
    prisma.systemSettings.findMany({
      where: regionId
        ? { key: `${EQUITY_CAPITAL_SETTINGS_PREFIX}${regionId}` }
        : { key: { startsWith: EQUITY_CAPITAL_SETTINGS_PREFIX } },
    }),
  ]);

  const activeWallets: BankWalletOption[] =
    activeWalletsDoc.length > 0 ? (activeWalletsDoc as BankWalletOption[]) : DEFAULT_WALLETS;

  // Compute all-time closing wallet balances across the full ledger using existing helper
  const walletNets = await getAllWalletsOpeningNets({
    regionId,
    beforeDate: new Date('2100-01-01T00:00:00.000Z'),
    wallets: activeWallets,
  });

  const walletNameMap = new Map<string, string>();
  const walletInputs = activeWallets.map((w) => {
    walletNameMap.set(w.code, w.name);
    return {
      code: w.code,
      name: w.name,
      type: w.type ?? null,
      balance: Number(walletNets[w.code] || 0),
    };
  });

  // Resolve latest 11.8kg plant price per region + global default fallback
  const plantPriceByRegion = new Map<string, number>();
  let fallbackPlantPrice118kg: number | null = null;
  let latestBranchPrice: number | null = null;

  for (const row of plantPrices) {
    const price = Number(row.plantPrice118kg || 0);
    if (price <= 0) continue;

    if (row.regionId == null) {
      if (fallbackPlantPrice118kg === null) {
        fallbackPlantPrice118kg = price;
      }
    } else if (!plantPriceByRegion.has(row.regionId)) {
      plantPriceByRegion.set(row.regionId, price);
      if (regionId && row.regionId === regionId && latestBranchPrice === null) {
        latestBranchPrice = price;
      }
    }
  }

  const effectiveLatestPlantPrice =
    latestBranchPrice ??
    fallbackPlantPrice118kg ??
    (plantPriceByRegion.size > 0 ? Array.from(plantPriceByRegion.values())[0] : null);

  // Resolve latest active gas purchase 11.8kg base price per region + legacy null fallback
  const gasPurchaseByRegion = new Map<string, number>();
  let fallbackGasPurchase118kg: number | null = null;
  let latestBranchGasPrice: number | null = null;

  for (const batch of gasPurchaseBatches) {
    const price = Number(batch.basePricePer11_8kg || 0);
    if (price <= 0) continue;

    if (batch.regionId == null) {
      if (fallbackGasPurchase118kg === null) {
        fallbackGasPurchase118kg = price;
      }
    } else if (!gasPurchaseByRegion.has(batch.regionId)) {
      gasPurchaseByRegion.set(batch.regionId, price);
      if (regionId && batch.regionId === regionId && latestBranchGasPrice === null) {
        latestBranchGasPrice = price;
      }
    }
  }

  const effectiveLatestGasPurchaseBase =
    latestBranchGasPrice ??
    fallbackGasPurchase118kg ??
    (gasPurchaseByRegion.size > 0 ? Array.from(gasPurchaseByRegion.values())[0] : null);

  // Value FULL cylinder gas at last gas purchase base price per region, falling back to plant price.
  const effectiveGasCostByRegion = new Map<string, number>();
  const allValuationRegionIds = new Set<string>([
    ...plantPriceByRegion.keys(),
    ...gasPurchaseByRegion.keys(),
  ]);
  for (const cyl of cylinders) {
    if (cyl.regionId) allValuationRegionIds.add(cyl.regionId);
  }
  for (const rid of allValuationRegionIds) {
    const resolved =
      gasPurchaseByRegion.get(rid) ??
      (regionId && rid === regionId ? fallbackGasPurchase118kg : null) ??
      plantPriceByRegion.get(rid);
    if (resolved != null && resolved > 0) {
      effectiveGasCostByRegion.set(rid, resolved);
    }
  }
  const effectiveGasCostFallback118kg = fallbackGasPurchase118kg ?? fallbackPlantPrice118kg;
  const hasAnyGasPurchaseCost = regionId
    ? (latestBranchGasPrice ?? fallbackGasPurchase118kg) !== null
    : effectiveLatestGasPurchaseBase !== null;

  const regionNameMap = new Map<string, string>(
    allRegions.map((r) => [r.id, r.name])
  );

  // Filter BankMovements to capital injections / owner drawings only
  const equityMovements = taggedMovements.filter(
    (m) =>
      (m.type === 'DEPOSIT' && isOwnerCapitalNote(m.notes)) ||
      (m.type === 'WITHDRAWAL' && isOwnerDrawingNote(m.notes))
  );

  // Flatten SystemSettings opening/historical capital entries
  const openingEntries: CapitalSettingsEntry[] = [];
  const openingRowsWithKey: Array<{ entry: CapitalSettingsEntry; settingsKey: string }> = [];

  for (const setting of settingsRows) {
    const parsed = parseCapitalEntriesJson(setting.value);
    for (const entry of parsed) {
      openingEntries.push(entry);
      openingRowsWithKey.push({ entry, settingsKey: setting.key });
    }
  }

  const vendorInputs = vendors.map((v) => ({
    id: v.id,
    name: v.companyName,
    purchasesTotal: v.purchase_entries.reduce((s, p) => s + Number(p.totalPrice || 0), 0),
    paymentsTotal: v.payments.reduce((s, p) => s + Number(p.amount || 0), 0),
  }));

  const calculation = calculateEquitySummary({
    wallets: walletInputs,
    cylinders: cylinders.map((c) => ({
      id: c.id,
      cylinderType: c.cylinderType,
      capacity: c.capacity != null ? Number(c.capacity) : null,
      currentStatus: c.currentStatus,
      purchasePrice: c.purchasePrice != null ? Number(c.purchasePrice) : 0,
      regionId: c.regionId,
    })),
    plantPriceByRegion: effectiveGasCostByRegion,
    fallbackPlantPrice118kg: effectiveGasCostFallback118kg,
    calculateGasUnitCost: calculateGasUnitCostFromPlant,
    customItems: customItems.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.type,
      totalCost: i.totalCost != null ? Number(i.totalCost) : null,
      costPrice: i.costPerPiece != null ? Number(i.costPerPiece) : null,
      quantity: i.quantity != null ? Number(i.quantity) : null,
    })),
    b2bCustomers: b2bCustomers.map((c) => ({
      id: c.id,
      name: c.name,
      ledgerBalance: Number(c.ledgerBalance || 0),
    })),
    vendors: vendorInputs,
    b2cSecurityDepositsHeld: calculateB2cGrossSecurityDeposits(
      activeB2cHoldings.map((h) => ({
        securityAmount: Number(h.securityAmount || 0),
        quantity: Number(h.quantity || 0),
      }))
    ),
    personalExpensesTotal: Number(personalExpenseAgg._sum.amount || 0),
    bankMovements: equityMovements.map((m) => ({
      id: m.id,
      type: m.type,
      amount: Number(m.amount || 0),
      notes: m.notes,
      movementDate: m.movementDate,
    })),
    openingEntries,
  });

  const movementRows: EquityCapitalLedgerRow[] = equityMovements.map((m) => {
    const isCapital = m.type === 'DEPOSIT';
    const walletCode = isCapital ? m.toMethod : m.fromMethod;
    return {
      id: m.id,
      source: 'BANK_MOVEMENT',
      entryType: isCapital ? 'CAPITAL_INJECTION' : 'OWNER_DRAWING',
      amount: roundWholeRupees(Number(m.amount || 0)),
      date: m.movementDate.toISOString(),
      walletCode: walletCode ?? null,
      walletName: walletCode ? (walletNameMap.get(walletCode) ?? walletCode) : null,
      notes: stripEquityTag(m.notes),
      regionId: m.regionId ?? null,
      regionName: m.regionId ? (regionNameMap.get(m.regionId) ?? null) : 'Global / Unassigned',
      recordedBy: userDisplayName(m.createdByUser),
    };
  });

  const settingsCapitalRows: EquityCapitalLedgerRow[] = openingRowsWithKey.map(
    ({ entry, settingsKey }) => ({
      id: entry.id,
      source: 'SETTINGS',
      settingsKey,
      entryType: entry.type,
      amount: roundWholeRupees(Number(entry.amount || 0)),
      date: entry.date,
      walletCode: null,
      walletName: null,
      notes: entry.notes || '',
      regionId: entry.regionId ?? null,
      regionName: entry.regionId ? (regionNameMap.get(entry.regionId) ?? null) : 'All Branches / Global',
      recordedBy: entry.createdByName ?? null,
    })
  );

  const capitalEntries = [...movementRows, ...settingsCapitalRows].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  return {
    regionId,
    regionName: activeRegion?.name ?? 'All Branches',
    calculatedAt: new Date().toISOString(),
    latestPlantPrice118kg:
      effectiveLatestPlantPrice != null ? roundWholeRupees(effectiveLatestPlantPrice) : null,
    latestGasPurchaseBase118kg:
      effectiveLatestGasPurchaseBase != null
        ? roundWholeRupees(effectiveLatestGasPurchaseBase)
        : null,
    gasCostSource: hasAnyGasPurchaseCost ? 'LAST_GAS_PURCHASE' : 'PLANT_PRICE_FALLBACK',
    calculation,
    wallets: activeWallets,
    capitalEntries,
  };
}

