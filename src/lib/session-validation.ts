import { createHmac } from 'node:crypto';

export interface SessionDbUserSnapshot {
  role: string;
  isActive: boolean;
  password: string;
  regionId: string | null;
  userRegions: Array<{ regionId: string }>;
}

/**
 * Derive a compact, non-reversible HMAC signature of a user's password hash
 * so JWT sessions can detect password resets without storing hashes in cookies.
 */
export function computePasswordSignature(passwordHash: string): string {
  const secret = process.env.NEXTAUTH_SECRET || 'flamora-session-secret';
  return createHmac('sha256', secret).update(passwordHash).digest('hex').slice(0, 24);
}

/**
 * Build the deduplicated list of accessible region IDs with the primary branch first.
 */
export function buildOrderedRegionIds(
  primaryRegionId: string | null | undefined,
  userRegions: Array<{ regionId: string }>
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  if (primaryRegionId) {
    seen.add(primaryRegionId);
    ids.push(primaryRegionId);
  }
  for (const ur of userRegions) {
    if (ur.regionId && !seen.has(ur.regionId)) {
      seen.add(ur.regionId);
      ids.push(ur.regionId);
    }
  }
  return ids;
}

/**
 * Return true when a user's current database state no longer matches the claims
 * stored in their active JWT session (account disabled/deleted, role switched,
 * password changed, or branch assignments altered).
 */
export function hasSessionClaimsDrift(params: {
  dbUser: SessionDbUserSnapshot | null;
  tokenRole: string | undefined;
  tokenRegionId: string | null | undefined;
  tokenRegionIds: string[] | undefined;
  tokenPwSig: string | undefined;
}): boolean {
  const { dbUser, tokenRole, tokenRegionId, tokenRegionIds, tokenPwSig } = params;

  if (!dbUser || dbUser.isActive === false) {
    return true;
  }

  if (dbUser.role !== tokenRole) {
    return true;
  }

  if (tokenPwSig && computePasswordSignature(dbUser.password) !== tokenPwSig) {
    return true;
  }

  if (dbUser.role === 'ADMIN' || dbUser.role === 'DELIVERY_GUY') {
    if ((dbUser.regionId ?? null) !== (tokenRegionId ?? null)) {
      return true;
    }

    if (Array.isArray(tokenRegionIds)) {
      const dbRegionIds = buildOrderedRegionIds(dbUser.regionId, dbUser.userRegions);
      if (
        dbRegionIds.length !== tokenRegionIds.length ||
        dbRegionIds.some((id, idx) => id !== tokenRegionIds[idx])
      ) {
        return true;
      }
    }
  }

  return false;
}

