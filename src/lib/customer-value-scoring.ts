export type CustomerCohort = 'B2B' | 'B2C';
export type CustomerValueTier = 'VIP' | 'CORE' | 'AT_RISK' | 'LOW_PRIORITY' | 'NEW';

export interface CustomerRawMetrics {
  id: string;
  name: string;
  cohort: CustomerCohort;
  contactPerson?: string | null;
  phone: string;
  createdAt: string;
  receivables: number;
  advanceCredit: number;
  creditLimit: number | null;
  totalOut: number;
  totalIn: number;
  realizedProfit: number;
  discountsGiven: number;
  cylindersDelivered: number;
  cylindersReturned: number;
  totalKgDelivered: number;
  buybackCount: number;
  securityReturnedCount: number;
  holdings: number;
  securityHeldAmount: number;
  orderCount: number;
  lastActivityAt: string | null;
  daysSinceLastActivity: number | null;
  accountAgeDays: number;
  stagnantDebt: boolean;
  stagnantHoldings: boolean;
  paymentTermsDays?: number | null;
  daysSinceLastPayment?: number | null;
  daysSinceLastReturn?: number | null;
  debtOverdue?: boolean;
  holdingsOverdue?: boolean;
}

export interface CustomerPillarScores {
  cashAndProfit: number;
  volumeAndTurnover: number;
  paymentHealth: number;
  disciplineAndRecency: number;
}

export interface ScoredCustomerInsight extends CustomerRawMetrics {
  rank: number;
  score: number;
  tier: CustomerValueTier;
  collectionRatio: number | null;
  returnRatio: number | null;
  cylinderTurnover: number | null;
  discountRate: number;
  pillarScores: CustomerPillarScores;
  signals: string[];
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatCompactRs(value: number): string {
  return `Rs ${Math.round(value).toLocaleString('en-PK')}`;
}

/**
 * Computes log-scaled rank percentiles in [0, 100] across a cohort.
 * Members with value <= 0 get 0. A single positive member gets 100.
 */
function percentileRankLog(values: number[]): number[] {
  const n = values.length;
  if (n === 0) return [];
  const transformed = values.map((v) => Math.log1p(Math.max(0, Number.isFinite(v) ? v : 0)));
  const positiveIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (transformed[i] > 0) positiveIndices.push(i);
  }
  const result = new Array<number>(n).fill(0);
  if (positiveIndices.length === 0) return result;
  if (positiveIndices.length === 1) {
    result[positiveIndices[0]] = 100;
    return result;
  }

  const sorted = positiveIndices
    .map((idx) => ({ idx, val: transformed[idx] }))
    .sort((a, b) => a.val - b.val);

  const count = sorted.length;
  let i = 0;
  while (i < count) {
    let j = i;
    while (j + 1 < count && sorted[j + 1].val === sorted[i].val) {
      j++;
    }
    const avgRank = (i + j) / 2;
    const pct = (avgRank / (count - 1)) * 100;
    for (let k = i; k <= j; k++) {
      result[sorted[k].idx] = pct;
    }
    i = j + 1;
  }
  return result;
}

function recencyScore(daysSinceLastActivity: number | null, halfLifeDays: number): number {
  if (daysSinceLastActivity === null || !Number.isFinite(daysSinceLastActivity)) return 0;
  const days = Math.max(0, daysSinceLastActivity);
  return clamp(Math.pow(0.5, days / halfLifeDays) * 100, 0, 100);
}

function buildSignals(params: {
  raw: CustomerRawMetrics;
  tier: CustomerValueTier;
  collectionRatio: number | null;
  returnRatio: number | null;
  cylinderTurnover: number | null;
  discountRate: number;
}): string[] {
  const { raw, tier, collectionRatio, returnRatio, cylinderTurnover, discountRate } = params;
  const signals: string[] = [];

  if (raw.cohort === 'B2B') {
    const isDebtOverdue = Boolean(raw.debtOverdue ?? (raw.stagnantDebt && raw.receivables > 0));
    const isHoldingsOverdue = Boolean(raw.holdingsOverdue ?? (raw.stagnantHoldings && raw.holdings > 0));

    const riskSignals: string[] = [];
    if (isDebtOverdue && raw.receivables > 0) {
      riskSignals.push(
        raw.daysSinceLastPayment != null
          ? `Overdue ${formatCompactRs(raw.receivables)} (${Math.round(raw.daysSinceLastPayment)}d)`
          : `Overdue ${formatCompactRs(raw.receivables)}`,
      );
    } else if (raw.stagnantDebt && raw.receivables > 0) {
      riskSignals.push('Unpaid 7d+');
    }
    if (raw.creditLimit !== null && raw.creditLimit > 0 && raw.receivables > raw.creditLimit) {
      riskSignals.push('Over credit limit');
    }
    if (collectionRatio !== null && collectionRatio < 0.65 && raw.receivables > 0) {
      riskSignals.push(`Low collection ${Math.round(collectionRatio * 100)}%`);
    }
    if (isHoldingsOverdue && raw.holdings > 0) {
      riskSignals.push(`${raw.holdings} cyl 30d+ idle`);
    } else if (raw.stagnantHoldings && raw.holdings > 0) {
      riskSignals.push(`${raw.holdings} cyl 7d+`);
    }
    if (discountRate > 0.08 && raw.discountsGiven > 0) {
      riskSignals.push(`Heavy discount ${Math.round(discountRate * 100)}%`);
    }

    const positiveSignals: string[] = [];
    if (collectionRatio !== null && collectionRatio >= 0.9 && raw.totalIn > 0) {
      positiveSignals.push(`${Math.round(collectionRatio * 100)}% collected`);
    }
    if (cylinderTurnover !== null && cylinderTurnover >= 2 && raw.cylindersDelivered > 0) {
      positiveSignals.push(`${round1(cylinderTurnover)}x turnover`);
    }
    if (returnRatio !== null && returnRatio >= 0.85 && raw.cylindersDelivered > 0) {
      positiveSignals.push(`${Math.round(returnRatio * 100)}% returned`);
    }
    if (raw.totalKgDelivered > 0) {
      positiveSignals.push(`${Math.round(raw.totalKgDelivered).toLocaleString('en-PK')} kg gas`);
    }
    if (raw.daysSinceLastActivity !== null && raw.daysSinceLastActivity <= 7) {
      positiveSignals.push(raw.daysSinceLastActivity <= 0 ? 'Active today' : `Active ${Math.round(raw.daysSinceLastActivity)}d ago`);
    }

    const neutralSignals: string[] = [];
    if (raw.daysSinceLastActivity === null) {
      neutralSignals.push('No orders yet');
    } else if (raw.daysSinceLastActivity > 30) {
      neutralSignals.push(`Idle ${Math.round(raw.daysSinceLastActivity)}d`);
    }
    if (raw.orderCount > 0 && raw.orderCount <= 1) {
      neutralSignals.push('1 order');
    }

    const ordered =
      tier === 'AT_RISK'
        ? [...riskSignals, ...positiveSignals, ...neutralSignals]
        : tier === 'LOW_PRIORITY' || tier === 'NEW'
          ? [...neutralSignals, ...riskSignals, ...positiveSignals]
          : [...positiveSignals, ...riskSignals, ...neutralSignals];

    for (const s of ordered) {
      if (signals.length >= 3) break;
      if (!signals.includes(s)) signals.push(s);
    }
    return signals;
  }

  // B2C signals
  const riskSignals: string[] = [];
  if (raw.securityReturnedCount > 0 && raw.holdings === 0) {
    riskSignals.push('Security returned (exited)');
  }
  if (raw.holdings > 0 && raw.daysSinceLastActivity !== null && raw.daysSinceLastActivity > 60) {
    riskSignals.push(`Idle holder ${Math.round(raw.daysSinceLastActivity)}d`);
  }

  const positiveSignals: string[] = [];
  if (raw.orderCount >= 3) {
    positiveSignals.push(`${raw.orderCount} repeat orders`);
  } else if (raw.orderCount >= 2) {
    positiveSignals.push(`${raw.orderCount} orders`);
  }
  if (raw.totalKgDelivered > 0) {
    positiveSignals.push(`${Math.round(raw.totalKgDelivered).toLocaleString('en-PK')} kg gas`);
  }
  if (raw.daysSinceLastActivity !== null && raw.daysSinceLastActivity <= 14) {
    positiveSignals.push(raw.daysSinceLastActivity <= 0 ? 'Active today' : `Active ${Math.round(raw.daysSinceLastActivity)}d ago`);
  }
  if (raw.holdings > 0) {
    positiveSignals.push(`${raw.holdings} active holding`);
  }

  const neutralSignals: string[] = [];
  if (raw.daysSinceLastActivity === null) {
    neutralSignals.push('No orders yet');
  } else if (raw.daysSinceLastActivity > 45) {
    neutralSignals.push(`Idle ${Math.round(raw.daysSinceLastActivity)}d`);
  }
  if (raw.orderCount === 1) {
    neutralSignals.push('Single order');
  }
  if (raw.holdings === 0 && raw.securityReturnedCount === 0) {
    neutralSignals.push('No security holding');
  }

  const ordered =
    riskSignals.length > 0
      ? [...riskSignals, ...positiveSignals, ...neutralSignals]
      : tier === 'LOW_PRIORITY' || tier === 'NEW'
        ? [...neutralSignals, ...positiveSignals]
        : [...positiveSignals, ...neutralSignals];

  for (const s of ordered) {
    if (signals.length >= 3) break;
    if (!signals.includes(s)) signals.push(s);
  }
  return signals;
}

export function scoreCustomerCohort(customers: CustomerRawMetrics[]): ScoredCustomerInsight[] {
  if (customers.length === 0) return [];

  const totalInPct = percentileRankLog(customers.map((c) => c.totalIn));
  const profitPct = percentileRankLog(customers.map((c) => Math.max(0, c.realizedProfit)));
  const kgPct = percentileRankLog(customers.map((c) => c.totalKgDelivered));
  const deliveredPct = percentileRankLog(customers.map((c) => c.cylindersDelivered));
  const turnoverValues = customers.map((c) => c.cylindersDelivered / Math.max(1, c.holdings));
  const turnoverPct = percentileRankLog(turnoverValues);
  const orderPct = percentileRankLog(customers.map((c) => c.orderCount));

  const scored = customers.map((raw, i): ScoredCustomerInsight => {
    const collectionRatio =
      raw.totalOut > 0 ? clamp(raw.totalIn / raw.totalOut, 0, 1) : null;
    const returnRatio =
      raw.cylindersDelivered > 0
        ? clamp(raw.cylindersReturned / raw.cylindersDelivered, 0, 1)
        : null;
    // Cylinder turnover (Delivered / Holdings) only applies to uncollateralized B2B holdings.
    // B2C holdings are security-backed, so dividing by max(1, 0) on exit would distort scores.
    const cylinderTurnover =
      raw.cohort === 'B2B' && raw.holdings > 0
        ? round1(raw.cylindersDelivered / raw.holdings)
        : null;
    const discountRate =
      raw.totalOut + raw.discountsGiven > 0
        ? clamp(raw.discountsGiven / (raw.totalOut + raw.discountsGiven), 0, 1)
        : 0;

    const isDebtOverdue = Boolean(raw.debtOverdue ?? (raw.stagnantDebt && raw.receivables > 0));
    const isHoldingsOverdue = Boolean(raw.holdingsOverdue ?? (raw.stagnantHoldings && raw.holdings > 0));

    let cashAndProfit = 0;
    let volumeAndTurnover = 0;
    let paymentHealth = 0;
    let disciplineAndRecency = 0;
    let totalScore = 0;

    if (raw.cohort === 'B2B') {
      cashAndProfit = clamp(0.65 * totalInPct[i] + 0.35 * profitPct[i], 0, 100);
      volumeAndTurnover = clamp(
        0.45 * kgPct[i] + 0.30 * turnoverPct[i] + 0.25 * orderPct[i],
        0,
        100,
      );

      const baseCollection =
        collectionRatio !== null ? collectionRatio * 100 : raw.receivables > 0 ? 0 : 70;
      const burdenRatio =
        raw.totalOut + raw.receivables > 0
          ? clamp(raw.receivables / (raw.totalOut + raw.receivables), 0, 1)
          : 0;
      let burdenPenalty = burdenRatio * 25;
      if (raw.creditLimit !== null && raw.creditLimit > 0 && raw.receivables > raw.creditLimit) {
        burdenPenalty += 10;
      }
      burdenPenalty = Math.min(35, burdenPenalty);
      const stagnantDebtPenalty = isDebtOverdue
        ? 20
        : raw.stagnantDebt && raw.receivables > 0
          ? 6
          : 0;
      const discountPenalty =
        discountRate > 0.05 ? Math.min(10, (discountRate - 0.05) * 100) : 0;
      paymentHealth = clamp(
        baseCollection - burdenPenalty - stagnantDebtPenalty - discountPenalty,
        0,
        100,
      );

      const baseReturn =
        returnRatio !== null ? returnRatio * 100 : raw.holdings > 0 ? 30 : 80;
      const recency = recencyScore(raw.daysSinceLastActivity, 30);
      disciplineAndRecency = clamp(
        0.45 * baseReturn +
          0.40 * recency +
          0.15 * (isHoldingsOverdue ? 0 : raw.stagnantHoldings ? 60 : 100),
        0,
        100,
      );

      totalScore =
        0.30 * cashAndProfit +
        0.25 * volumeAndTurnover +
        0.25 * paymentHealth +
        0.20 * disciplineAndRecency;
    } else {
      cashAndProfit = clamp(0.60 * totalInPct[i] + 0.40 * profitPct[i], 0, 100);
      volumeAndTurnover = clamp(
        0.40 * kgPct[i] + 0.30 * deliveredPct[i] + 0.30 * orderPct[i],
        0,
        100,
      );
      const recency = recencyScore(raw.daysSinceLastActivity, 45);
      const frequencyTier =
        raw.orderCount >= 3 ? 100 : raw.orderCount === 2 ? 70 : raw.orderCount === 1 ? 35 : 0;
      disciplineAndRecency = clamp(0.70 * recency + 0.30 * frequencyTier, 0, 100);

      // For B2C (cash-on-delivery), paymentHealth represents Retention & Commitment
      paymentHealth =
        raw.holdings > 0
          ? 100
          : raw.securityReturnedCount > 0
            ? 0
            : raw.orderCount > 0
              ? 60
              : 25;

      totalScore =
        0.30 * cashAndProfit +
        0.30 * volumeAndTurnover +
        0.20 * disciplineAndRecency +
        0.20 * paymentHealth;
    }

    const score = Math.round(clamp(totalScore, 0, 100));

    let tier: CustomerValueTier;
    const isNew =
      raw.accountAgeDays <= 14 &&
      raw.orderCount < 2 &&
      raw.receivables <= 0 &&
      !raw.stagnantHoldings &&
      raw.securityReturnedCount === 0;

    const isAtRisk =
      raw.cohort === 'B2B'
        ? isDebtOverdue ||
          isHoldingsOverdue ||
          (raw.receivables > 0 &&
            raw.totalOut > 0 &&
            collectionRatio !== null &&
            collectionRatio < 0.65) ||
          (raw.creditLimit !== null && raw.creditLimit > 0 && raw.receivables > raw.creditLimit)
        : false;

    const isB2cExited =
      raw.cohort === 'B2C' && raw.securityReturnedCount > 0 && raw.holdings === 0;

    if (isNew) {
      tier = 'NEW';
    } else if (isAtRisk) {
      tier = 'AT_RISK';
    } else if (score >= 75) {
      // Exited B2C accounts stay visible as Core (with churn signal) rather than active VIP.
      tier = isB2cExited ? 'CORE' : 'VIP';
    } else if (score >= 48) {
      tier = 'CORE';
    } else {
      tier = 'LOW_PRIORITY';
    }

    const signals = buildSignals({
      raw,
      tier,
      collectionRatio,
      returnRatio,
      cylinderTurnover,
      discountRate,
    });

    return {
      ...raw,
      rank: 0,
      score,
      tier,
      collectionRatio: collectionRatio !== null ? round1(collectionRatio * 100) / 100 : null,
      returnRatio: returnRatio !== null ? round1(returnRatio * 100) / 100 : null,
      cylinderTurnover,
      discountRate: round1(discountRate * 1000) / 1000,
      pillarScores: {
        cashAndProfit: Math.round(cashAndProfit),
        volumeAndTurnover: Math.round(volumeAndTurnover),
        paymentHealth: Math.round(paymentHealth),
        disciplineAndRecency: Math.round(disciplineAndRecency),
      },
      signals,
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.totalIn !== a.totalIn) return b.totalIn - a.totalIn;
    if (b.cylindersDelivered !== a.cylindersDelivered) return b.cylindersDelivered - a.cylindersDelivered;
    return a.name.localeCompare(b.name);
  });

  return scored.map((c, idx) => ({ ...c, rank: idx + 1 }));
}

export function scoreAllCustomers(customers: CustomerRawMetrics[]): ScoredCustomerInsight[] {
  const b2b = customers.filter((c) => c.cohort === 'B2B');
  const b2c = customers.filter((c) => c.cohort === 'B2C');
  const combined = [...scoreCustomerCohort(b2b), ...scoreCustomerCohort(b2c)];

  combined.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.totalIn !== a.totalIn) return b.totalIn - a.totalIn;
    if (b.cylindersDelivered !== a.cylindersDelivered) return b.cylindersDelivered - a.cylindersDelivered;
    return a.name.localeCompare(b.name);
  });

  return combined.map((c, idx) => ({ ...c, rank: idx + 1 }));
}

