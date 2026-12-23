import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import { buildCylinderVariantKey } from '@/lib/cylinder-variant-key';

export function resolveB2cVariantKey(
  cylinderType: string,
  cylinderVariantKey?: string | null,
): string {
  const trimmed = cylinderVariantKey?.trim();
  if (trimmed) return trimmed;
  return buildCylinderVariantKey({
    cylinderType,
    typeName: null,
    capacity: getCapacityFromTypeString(cylinderType),
  });
}

export interface B2cInitialFillAllocation {
  holdingId: string;
  quantity: number;
}

export function parseInitialFillAllocations(raw: unknown): B2cInitialFillAllocation[] {
  if (!Array.isArray(raw)) return [];
  const result: B2cInitialFillAllocation[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const holdingId = typeof rec.holdingId === 'string' ? rec.holdingId.trim() : '';
    const quantity = typeof rec.quantity === 'number' ? rec.quantity : Number(rec.quantity);
    if (!holdingId || !Number.isInteger(quantity) || quantity <= 0) continue;
    result.push({ holdingId, quantity });
  }
  return result;
}

export interface B2cGasRowPlanInput {
  cylinderType: string;
  cylinderVariantKey?: string | null;
  quantity: number;
  forceRefillSwap?: boolean;
}

export interface B2cGasRowInventoryPlan {
  variantKey: string;
  quantity: number;
  coveredBySameBillDeposit: number;
  coveredByPriorDeposit: number;
  settledPriorPendingOnSwap: number;
  refillSwapQuantity: number;
  hasPriorPendingAvailable: boolean;
}

export interface B2cInventoryPlanResult {
  rows: B2cGasRowInventoryPlan[];
  refillSwapByVariant: Map<string, number>;
  requiredFullByVariant: Map<string, number>;
}

/**
 * Computes exact per-row physical cylinder movements for B2C gas items.
 *
 * Allocation order for each gas row (by variantKey):
 * 1. Same-bill security deposits (already moved FULL -> WITH_CUSTOMER).
 * 2. Prior-bill holdings with unbilled initial gas fills (`initialGasPending > 0`),
 *    unless `forceRefillSwap` is set (in which case the gas swaps FULL -> EMPTY and
 *    up to the remaining qty of stale prior pending fills is settled).
 * 3. Any remaining quantity is a refill swap (FULL -> EMPTY).
 */
export function computeB2cInventoryPlan(params: {
  gasItems: B2cGasRowPlanInput[];
  depositQtyByVariant: Map<string, number>;
  priorPendingByVariant: Map<string, number>;
}): B2cInventoryPlanResult {
  const { gasItems, depositQtyByVariant, priorPendingByVariant } = params;
  const sameBillPool = new Map<string, number>();
  for (const [vk, qty] of depositQtyByVariant.entries()) {
    sameBillPool.set(vk, Math.max(0, Math.floor(Number(qty) || 0)));
  }
  const priorPool = new Map<string, number>();
  for (const [vk, qty] of priorPendingByVariant.entries()) {
    priorPool.set(vk, Math.max(0, Math.floor(Number(qty) || 0)));
  }

  const refillSwapByVariant = new Map<string, number>();
  const rows: B2cGasRowInventoryPlan[] = gasItems.map((item) => {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    const hasVariant = Boolean(item.cylinderType || item.cylinderVariantKey?.trim());
    if (!hasVariant) {
      return {
        variantKey: '',
        quantity: 0,
        coveredBySameBillDeposit: 0,
        coveredByPriorDeposit: 0,
        settledPriorPendingOnSwap: 0,
        refillSwapQuantity: 0,
        hasPriorPendingAvailable: false,
      };
    }

    const vk = resolveB2cVariantKey(item.cylinderType, item.cylinderVariantKey);
    const availableSameBill = sameBillPool.get(vk) ?? 0;
    const availablePrior = priorPool.get(vk) ?? 0;

    if (qty <= 0) {
      return {
        variantKey: vk,
        quantity: 0,
        coveredBySameBillDeposit: 0,
        coveredByPriorDeposit: 0,
        settledPriorPendingOnSwap: 0,
        refillSwapQuantity: 0,
        hasPriorPendingAvailable: availablePrior > 0 && availableSameBill === 0,
      };
    }

    const coveredBySameBillDeposit = Math.min(qty, availableSameBill);
    sameBillPool.set(vk, availableSameBill - coveredBySameBillDeposit);

    const afterSameBill = qty - coveredBySameBillDeposit;
    const hasPriorPendingAvailable = availablePrior > 0 && afterSameBill > 0;

    let coveredByPriorDeposit = 0;
    let settledPriorPendingOnSwap = 0;
    let refillSwapQuantity = 0;

    if (item.forceRefillSwap) {
      settledPriorPendingOnSwap = Math.min(afterSameBill, availablePrior);
      priorPool.set(vk, availablePrior - settledPriorPendingOnSwap);
      refillSwapQuantity = afterSameBill;
    } else {
      coveredByPriorDeposit = Math.min(afterSameBill, availablePrior);
      priorPool.set(vk, availablePrior - coveredByPriorDeposit);
      refillSwapQuantity = afterSameBill - coveredByPriorDeposit;
    }

    if (refillSwapQuantity > 0) {
      refillSwapByVariant.set(vk, (refillSwapByVariant.get(vk) ?? 0) + refillSwapQuantity);
    }

    return {
      variantKey: vk,
      quantity: qty,
      coveredBySameBillDeposit,
      coveredByPriorDeposit,
      settledPriorPendingOnSwap,
      refillSwapQuantity,
      hasPriorPendingAvailable,
    };
  });

  const requiredFullByVariant = new Map<string, number>();
  for (const [vk, qty] of depositQtyByVariant.entries()) {
    const clean = Math.max(0, Math.floor(Number(qty) || 0));
    if (clean > 0) {
      requiredFullByVariant.set(vk, (requiredFullByVariant.get(vk) ?? 0) + clean);
    }
  }
  for (const [vk, swapQty] of refillSwapByVariant.entries()) {
    if (swapQty > 0) {
      requiredFullByVariant.set(vk, (requiredFullByVariant.get(vk) ?? 0) + swapQty);
    }
  }

  return { rows, refillSwapByVariant, requiredFullByVariant };
}

