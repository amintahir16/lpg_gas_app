/**
 * Pure accounting and valuation helpers for Business Equity & Owner Capital tracking.
 *
 * Accounting identities enforced across every calculation:
 *   Total Assets - Total Liabilities = Total Business Equity (whole PKR)
 *   Net Owner Capital + Retained Business Profit = Total Business Equity (whole PKR)
 *
 * Kept database-free so it can be unit-tested exhaustively without a live database.
 */

export const OWNER_CAPITAL_TAG = '[OWNER_CAPITAL]';
export const OWNER_DRAWING_TAG = '[OWNER_DRAWING]';
export const EQUITY_CAPITAL_SETTINGS_PREFIX = 'equity_capital_entries:';
/** B2C return policy: 75% of security deposit is refunded; 25% is non-refundable retention profit. */
export const B2C_SECURITY_REFUND_RATE = 0.75;

export type CapitalEntryType =
  | 'CAPITAL_INJECTION'
  | 'OWNER_DRAWING'
  | 'OPENING_CAPITAL'
  | 'HISTORICAL_DRAWING';

export interface CapitalSettingsEntry {
  id: string;
  type: 'OPENING_CAPITAL' | 'HISTORICAL_DRAWING';
  amount: number;
  date: string;
  notes: string;
  regionId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface WalletBalanceInput {
  code: string;
  name: string;
  type?: string | null;
  balance: number;
}

export interface EquityCylinderInput {
  id: string;
  cylinderType: string;
  capacity?: number | null;
  currentStatus: string;
  purchasePrice?: number | null;
  regionId?: string | null;
}

export interface EquityCustomItemInput {
  id?: string;
  name?: string;
  category?: string;
  totalCost?: number | null;
  costPrice?: number | null;
  quantity?: number | null;
}

export interface EquityB2BCustomerInput {
  id?: string;
  name?: string;
  ledgerBalance: number;
}

export interface EquityVendorInput {
  id: string;
  name?: string;
  purchasesTotal: number;
  paymentsTotal: number;
}

export interface EquityCapitalMovementInput {
  id: string;
  type: string;
  amount: number;
  notes?: string | null;
  movementDate: string | Date;
}

export interface CalculateEquityInput {
  wallets: WalletBalanceInput[];
  cylinders: EquityCylinderInput[];
  plantPriceByRegion: ReadonlyMap<string, number>;
  fallbackPlantPrice118kg: number | null;
  calculateGasUnitCost: (plantPrice118kg: number, capacityKg: number) => number;
  customItems: EquityCustomItemInput[];
  b2bCustomers: EquityB2BCustomerInput[];
  vendors: EquityVendorInput[];
  /** Gross security deposit held on active unreturned B2C cylinders (before 75% refund rate). */
  b2cSecurityDepositsHeld: number;
  personalExpensesTotal: number;
  bankMovements: EquityCapitalMovementInput[];
  openingEntries: CapitalSettingsEntry[];
}

export interface FullCylinderGasValuation {
  fullCylinderCount: number;
  pricedFullCylinderCount: number;
  unpricedFullCylinderCount: number;
  totalGasValue: number;
}

export interface EquityAssetBreakdown {
  cashAndWallets: number;
  cylinderShells: number;
  gasInFullCylinders: number;
  accessoriesAndOtherStock: number;
  b2bReceivables: number;
  vendorAdvances: number;
}

export interface EquityLiabilityBreakdown {
  vendorPayables: number;
  b2cSecurityDeposits: number;
  b2bCustomerAdvances: number;
}

export interface EquityCapitalTracker {
  openingCapital: number;
  walletCapitalInjections: number;
  capitalPutIn: number;
  personalExpenses: number;
  taggedOwnerWithdrawals: number;
  historicalDrawings: number;
  ownerDrawings: number;
  netOwnerCapital: number;
  retainedProfit: number;
}

export interface EquityCalculationResult {
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  assets: EquityAssetBreakdown;
  liabilities: EquityLiabilityBreakdown;
  capitalTracker: EquityCapitalTracker;
  inventoryMeta: {
    totalCylinderCount: number;
    fullCylinderCount: number;
    emptyCylinderCount: number;
    withCustomerCylinderCount: number;
    otherStatusCylinderCount: number;
    pricedFullCylinderCount: number;
    unpricedFullCylinderCount: number;
    customItemCount: number;
    walletBreakdown: WalletBalanceInput[];
    b2cGrossSecurityDeposits: number;
    positiveB2bCustomerCount: number;
    creditB2bCustomerCount: number;
    payableVendorCount: number;
    advanceVendorCount: number;
  };
}

/** Round to nearest whole rupee while normalizing -0 to 0. */
export function roundWholeRupees(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(num);
  return rounded === 0 ? 0 : rounded;
}

export function isOwnerCapitalNote(notes: string | null | undefined): boolean {
  return (notes ?? '').trimStart().startsWith(OWNER_CAPITAL_TAG);
}

export function isOwnerDrawingNote(notes: string | null | undefined): boolean {
  return (notes ?? '').trimStart().startsWith(OWNER_DRAWING_TAG);
}

export function formatOwnerCapitalNote(
  type: 'CAPITAL_INJECTION' | 'OWNER_DRAWING',
  userNotes?: string | null
): string {
  const tag = type === 'CAPITAL_INJECTION' ? OWNER_CAPITAL_TAG : OWNER_DRAWING_TAG;
  const trimmed = (userNotes ?? '').trim();
  return trimmed ? `${tag} ${trimmed}` : tag;
}

export function stripEquityTag(notes: string | null | undefined): string {
  const raw = (notes ?? '').trim();
  if (raw.startsWith(OWNER_CAPITAL_TAG)) {
    return raw.slice(OWNER_CAPITAL_TAG.length).trim();
  }
  if (raw.startsWith(OWNER_DRAWING_TAG)) {
    return raw.slice(OWNER_DRAWING_TAG.length).trim();
  }
  return raw;
}

/**
 * Resolve cylinder gas capacity in kg from the explicit capacity column first,
 * falling back to parsing enum names such as DOMESTIC_11_8KG or COMMERCIAL_45_4KG.
 */
export function resolveCylinderCapacityKg(
  cylinderType: string,
  capacity?: number | null
): number {
  const explicit = Number(capacity);
  if (Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }

  const underscoreMatch = cylinderType.match(/(\d+)_(\d+)/);
  if (underscoreMatch) {
    const parsed = Number(`${underscoreMatch[1]}.${underscoreMatch[2]}`);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const decimalMatch = cylinderType.match(/(\d+(?:\.\d+)?)/);
  if (decimalMatch) {
    const parsed = Number(decimalMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return 0;
}

/**
 * Compute total gas inventory value inside cylinders currently marked FULL
 * using each cylinder's branch latest plant price (with fallback to global plant price).
 */
export function calculateFullCylinderGasValue(params: {
  cylinders: EquityCylinderInput[];
  plantPriceByRegion: ReadonlyMap<string, number>;
  fallbackPlantPrice118kg: number | null;
  calculateGasUnitCost: (plantPrice118kg: number, capacityKg: number) => number;
}): FullCylinderGasValuation {
  let fullCylinderCount = 0;
  let pricedFullCylinderCount = 0;
  let unpricedFullCylinderCount = 0;
  let totalGasValue = 0;

  for (const cyl of params.cylinders) {
    if (cyl.currentStatus !== 'FULL') continue;
    fullCylinderCount += 1;

    const capacityKg = resolveCylinderCapacityKg(cyl.cylinderType, cyl.capacity);
    const regionPrice =
      cyl.regionId != null ? params.plantPriceByRegion.get(cyl.regionId) : undefined;
    const plantPrice =
      regionPrice && regionPrice > 0
        ? regionPrice
        : params.fallbackPlantPrice118kg && params.fallbackPlantPrice118kg > 0
          ? params.fallbackPlantPrice118kg
          : 0;

    if (plantPrice > 0 && capacityKg > 0) {
      totalGasValue += params.calculateGasUnitCost(plantPrice, capacityKg);
      pricedFullCylinderCount += 1;
    } else {
      unpricedFullCylinderCount += 1;
    }
  }

  return {
    fullCylinderCount,
    pricedFullCylinderCount,
    unpricedFullCylinderCount,
    totalGasValue: roundWholeRupees(totalGasValue),
  };
}

/**
 * Compute B2B ledger positions:
 *   ledgerBalance > 0 -> customer owes us (Asset: B2B Receivables)
 *   ledgerBalance < 0 -> customer has prepaid credit (Liability: B2B Customer Advances)
 */
export function calculateB2bPositions(customers: EquityB2BCustomerInput[]): {
  receivables: number;
  customerAdvances: number;
  positiveCustomerCount: number;
  creditCustomerCount: number;
} {
  let receivables = 0;
  let customerAdvances = 0;
  let positiveCustomerCount = 0;
  let creditCustomerCount = 0;

  for (const customer of customers) {
    const balance = Number(customer.ledgerBalance) || 0;
    if (balance > 0) {
      receivables += balance;
      positiveCustomerCount += 1;
    } else if (balance < 0) {
      customerAdvances += Math.abs(balance);
      creditCustomerCount += 1;
    }
  }

  return {
    receivables: roundWholeRupees(receivables),
    customerAdvances: roundWholeRupees(customerAdvances),
    positiveCustomerCount,
    creditCustomerCount,
  };
}

/**
 * Compute net vendor payable / advance positions across active vendors:
 *   purchases - payments > 0 -> we owe vendor (Liability: Vendor Payables)
 *   purchases - payments < 0 -> prepaid credit with vendor (Asset: Vendor Advances)
 */
export function calculateVendorPositions(vendors: EquityVendorInput[]): {
  payables: number;
  advances: number;
  payableVendorCount: number;
  advanceVendorCount: number;
} {
  let payables = 0;
  let advances = 0;
  let payableVendorCount = 0;
  let advanceVendorCount = 0;

  for (const vendor of vendors) {
    const netBalance = (Number(vendor.purchasesTotal) || 0) - (Number(vendor.paymentsTotal) || 0);
    if (netBalance > 0) {
      payables += netBalance;
      payableVendorCount += 1;
    } else if (netBalance < 0) {
      advances += Math.abs(netBalance);
      advanceVendorCount += 1;
    }
  }

  return {
    payables: roundWholeRupees(payables),
    advances: roundWholeRupees(advances),
    payableVendorCount,
    advanceVendorCount,
  };
}

/**
 * Sum total gross B2C security deposits held on active unreturned holdings.
 * Each holding row stores `securityAmount` per cylinder, multiplied by `quantity`.
 */
export function calculateB2cGrossSecurityDeposits(
  holdings: ReadonlyArray<{ securityAmount?: number | null; quantity?: number | null }>
): number {
  let total = 0;
  for (const holding of holdings) {
    const perCylinder = Number(holding.securityAmount) || 0;
    const qty = Math.max(0, Number(holding.quantity ?? 1) || 0);
    if (perCylinder > 0 && qty > 0) {
      total += perCylinder * qty;
    }
  }
  return roundWholeRupees(total);
}

/**
 * Compute full Business Equity snapshot (Assets - Liabilities) and Owner Capital
 * reconciliation (Net Owner Capital + Retained Business Profit = Total Business Equity)
 * in exact whole PKR with zero rounding drift between breakdown rows and totals.
 */
export function calculateEquitySummary(
  input: CalculateEquityInput
): EquityCalculationResult {
  const walletBreakdown = input.wallets.map((w) => ({
    ...w,
    balance: roundWholeRupees(w.balance),
  }));
  const cashAndWallets = walletBreakdown.reduce((sum, w) => sum + w.balance, 0);

  let cylinderShellRaw = 0;
  let emptyCylinderCount = 0;
  let withCustomerCylinderCount = 0;
  let otherStatusCylinderCount = 0;

  for (const cyl of input.cylinders) {
    cylinderShellRaw += Number(cyl.purchasePrice) || 0;
    if (cyl.currentStatus === 'EMPTY') emptyCylinderCount += 1;
    else if (cyl.currentStatus === 'WITH_CUSTOMER') withCustomerCylinderCount += 1;
    else if (cyl.currentStatus !== 'FULL') otherStatusCylinderCount += 1;
  }

  const gasValuation = calculateFullCylinderGasValue({
    cylinders: input.cylinders,
    plantPriceByRegion: input.plantPriceByRegion,
    fallbackPlantPrice118kg: input.fallbackPlantPrice118kg,
    calculateGasUnitCost: input.calculateGasUnitCost,
  });

  let customItemsRaw = 0;
  for (const item of input.customItems) {
    if (item.totalCost != null && Number.isFinite(Number(item.totalCost))) {
      customItemsRaw += Number(item.totalCost);
    } else {
      customItemsRaw += (Number(item.costPrice) || 0) * (Number(item.quantity) || 0);
    }
  }

  const b2bPos = calculateB2bPositions(input.b2bCustomers);
  const vendorPos = calculateVendorPositions(input.vendors);

  const assets: EquityAssetBreakdown = {
    cashAndWallets: roundWholeRupees(cashAndWallets),
    cylinderShells: roundWholeRupees(cylinderShellRaw),
    gasInFullCylinders: gasValuation.totalGasValue,
    accessoriesAndOtherStock: roundWholeRupees(customItemsRaw),
    b2bReceivables: b2bPos.receivables,
    vendorAdvances: vendorPos.advances,
  };

  const b2cGrossSecurityDeposits = roundWholeRupees(input.b2cSecurityDepositsHeld);
  const liabilities: EquityLiabilityBreakdown = {
    vendorPayables: vendorPos.payables,
    b2cSecurityDeposits: roundWholeRupees(b2cGrossSecurityDeposits * B2C_SECURITY_REFUND_RATE),
    b2bCustomerAdvances: b2bPos.customerAdvances,
  };

  const totalAssets =
    assets.cashAndWallets +
    assets.cylinderShells +
    assets.gasInFullCylinders +
    assets.accessoriesAndOtherStock +
    assets.b2bReceivables +
    assets.vendorAdvances;

  const totalLiabilities =
    liabilities.vendorPayables +
    liabilities.b2cSecurityDeposits +
    liabilities.b2bCustomerAdvances;

  const totalEquity = totalAssets - totalLiabilities;

  let openingCapitalRaw = 0;
  let historicalDrawingsRaw = 0;
  for (const entry of input.openingEntries) {
    const amount = Number(entry.amount) || 0;
    if (amount <= 0) continue;
    if (entry.type === 'OPENING_CAPITAL') {
      openingCapitalRaw += amount;
    } else if (entry.type === 'HISTORICAL_DRAWING') {
      historicalDrawingsRaw += amount;
    }
  }

  let walletCapitalInjectionsRaw = 0;
  let taggedOwnerWithdrawalsRaw = 0;
  for (const mv of input.bankMovements) {
    const amount = Number(mv.amount) || 0;
    if (amount <= 0) continue;
    if (mv.type === 'DEPOSIT' && isOwnerCapitalNote(mv.notes)) {
      walletCapitalInjectionsRaw += amount;
    } else if (mv.type === 'WITHDRAWAL' && isOwnerDrawingNote(mv.notes)) {
      taggedOwnerWithdrawalsRaw += amount;
    }
  }

  const openingCapital = roundWholeRupees(openingCapitalRaw);
  const walletCapitalInjections = roundWholeRupees(walletCapitalInjectionsRaw);
  const capitalPutIn = openingCapital + walletCapitalInjections;

  const personalExpenses = roundWholeRupees(input.personalExpensesTotal);
  const taggedOwnerWithdrawals = roundWholeRupees(taggedOwnerWithdrawalsRaw);
  const historicalDrawings = roundWholeRupees(historicalDrawingsRaw);
  const ownerDrawings = personalExpenses + taggedOwnerWithdrawals + historicalDrawings;

  const netOwnerCapital = capitalPutIn - ownerDrawings;
  const retainedProfit = totalEquity - netOwnerCapital;

  return {
    totalAssets,
    totalLiabilities,
    totalEquity,
    assets,
    liabilities,
    capitalTracker: {
      openingCapital,
      walletCapitalInjections,
      capitalPutIn,
      personalExpenses,
      taggedOwnerWithdrawals,
      historicalDrawings,
      ownerDrawings,
      netOwnerCapital,
      retainedProfit,
    },
    inventoryMeta: {
      totalCylinderCount: input.cylinders.length,
      fullCylinderCount: gasValuation.fullCylinderCount,
      emptyCylinderCount,
      withCustomerCylinderCount,
      otherStatusCylinderCount,
      pricedFullCylinderCount: gasValuation.pricedFullCylinderCount,
      unpricedFullCylinderCount: gasValuation.unpricedFullCylinderCount,
      customItemCount: input.customItems.length,
      walletBreakdown,
      b2cGrossSecurityDeposits,
      positiveB2bCustomerCount: b2bPos.positiveCustomerCount,
      creditB2bCustomerCount: b2bPos.creditCustomerCount,
      payableVendorCount: vendorPos.payableVendorCount,
      advanceVendorCount: vendorPos.advanceVendorCount,
    },
  };
}

