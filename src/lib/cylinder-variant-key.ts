import { getCapacityFromTypeString, getCylinderTypeDisplayName } from '@/lib/cylinder-utils';

/**
 * Stable identity for cylinders: Prisma cylinderType string + normalized typeName + capacity.
 * Delimiter aligns with cylinder-dues / inventory stats grouping.
 */

export interface ParsedCylinderVariantKey {
  cylinderType: string;
  capacity: number | null;
  normalizedTypeNameLower: string | null;
}

/**
 * Normalizes a cylinder typeName for variant grouping/matching.
 * Empty strings and generic "Cylinder" map to null so capacity-only
 * cylinders (e.g. "15KG") group together consistently.
 */
export function normalizeVariantTypeNameLower(typeName?: string | null): string | null {
  const tnRaw = typeName?.trim().toLowerCase() ?? '';
  if (!tnRaw || tnRaw === 'null' || tnRaw === 'cylinder') {
    return null;
  }
  return tnRaw;
}

export function buildCylinderVariantKey(input: {
  cylinderType: string;
  typeName?: string | null;
  capacity?: number | string | null;
}): string {
  const cap =
    input.capacity === undefined || input.capacity === null || input.capacity === ''
      ? 'null'
      : String(
        typeof input.capacity === 'string' ? parseFloat(input.capacity) : input.capacity,
      );
  const tnNorm = normalizeVariantTypeNameLower(input.typeName) ?? 'null';
  return `${input.cylinderType}|||${cap}|||${tnNorm}`;
}

/** Returns null if key is not a compound variant key (legacy enum-only payloads). */
export function parseCylinderVariantKey(key: string): ParsedCylinderVariantKey | null {
  if (!key || typeof key !== 'string' || !key.includes('|||')) {
    return null;
  }
  const parts = key.split('|||');
  if (parts.length !== 3) return null;
  const cylinderType = parts[0];
  const capacityStr = parts[1];
  const tnLower = parts[2];
  const capacity =
    capacityStr === 'null' || capacityStr === ''
      ? null
      : (() => {
        const n = parseFloat(capacityStr);
        return Number.isFinite(n) ? n : null;
      })();
  const normalizedTypeNameLower =
    tnLower === 'null' || tnLower === '' ? null : tnLower.toLowerCase();
  return { cylinderType, capacity, normalizedTypeNameLower };
}

/**
 * Adds typeName/capacity filters when variantKey parses; otherwise { cylinderType } only.
 */
export function buildPrismaCylinderVariantWhere(
  baseCylinderType: string,
  variantKey?: string | null,
): Record<string, unknown> {
  const parsed = variantKey ? parseCylinderVariantKey(variantKey) : null;
  const cylType = parsed?.cylinderType ?? baseCylinderType;
  const w: Record<string, unknown> = { cylinderType: cylType };

  if (
    parsed?.capacity !== null &&
    parsed?.capacity !== undefined &&
    Number.isFinite(parsed.capacity)
  ) {
    w.capacity = parsed.capacity;
  }
  if (parsed?.normalizedTypeNameLower && parsed.normalizedTypeNameLower !== 'null') {
    w.typeName = {
      equals: parsed.normalizedTypeNameLower,
      mode: 'insensitive' as const,
    };
  } else if (parsed) {
    // Explicit no-typeName variant (`|||null`): match null/empty/generic "Cylinder"
    // via AND so callers that also spread `OR` clauses don't collide.
    w.AND = [
      {
        OR: [
          { typeName: null },
          { typeName: '' },
          { typeName: { equals: 'Cylinder', mode: 'insensitive' as const } },
        ],
      },
    ];
  }
  return w;
}

/** Build fallback display labels per raw cylinderType for legacy rows without cylinderVariantKey. */
export function buildCylinderTypeLabelMap(
  cylinderTypes: Array<{ cylinderType: string; typeName: string | null; capacity: unknown }>,
): Map<string, string> {
  return new Map(
    cylinderTypes.map((ct) => {
      const tnLower = normalizeVariantTypeNameLower(ct.typeName);
      if (tnLower) {
        const cap =
          ct.capacity != null ? Number(ct.capacity) : getCapacityFromTypeString(ct.cylinderType);
        const tn = tnLower.replace(/\b\w/g, (c) => c.toUpperCase());
        return [ct.cylinderType, `${tn} (${cap}kg)`];
      }
      return [ct.cylinderType, getCylinderTypeDisplayName(ct.cylinderType)];
    }),
  );
}

/** Resolve grouping key and display name using cylinderVariantKey first, falling back to cylinderType. */
export function resolveCylinderVariantGroup(
  cylinderType: string,
  cylinderVariantKey: string | null | undefined,
  typeLabels: Map<string, string>,
): { key: string; name: string; rawType: string } {
  const vk = cylinderVariantKey?.trim();
  const parsed = vk ? parseCylinderVariantKey(vk) : null;
  if (parsed?.cylinderType) {
    const baseType = parsed.cylinderType || cylinderType;
    const cap = parsed.capacity ?? getCapacityFromTypeString(baseType);
    const name =
      parsed.normalizedTypeNameLower && parsed.normalizedTypeNameLower !== 'null'
        ? `${parsed.normalizedTypeNameLower.replace(/\b\w/g, (c) => c.toUpperCase())} (${cap}kg)`
        : getCylinderTypeDisplayName(baseType);
    return { key: `${baseType}::${name.toLowerCase()}`, name, rawType: baseType };
  }
  const name = typeLabels.get(cylinderType) || getCylinderTypeDisplayName(cylinderType);
  return { key: `${cylinderType}::${name.toLowerCase()}`, name, rawType: cylinderType };
}
