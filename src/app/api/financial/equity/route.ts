import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db';
import { getActiveRegionId, regionScopedWhere } from '@/lib/region';
import { requireSuperAdmin } from '@/lib/apiAuth';
import {
  DEFAULT_WALLETS,
  isSelectablePaymentMethod,
  normalizePaymentMethodKey,
} from '@/lib/payment-methods';
import { combineLocalDateAndTime } from '@/lib/financial-period';
import {
  EQUITY_CAPITAL_SETTINGS_PREFIX,
  formatOwnerCapitalNote,
  isOwnerCapitalNote,
  isOwnerDrawingNote,
  roundWholeRupees,
  type CapitalEntryType,
  type CapitalSettingsEntry,
} from '@/lib/equity-calc';
import {
  getBusinessEquitySnapshot,
  parseCapitalEntriesJson,
} from '@/lib/equity-server';

function parseEntryDate(value: unknown): Date {
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return combineLocalDateAndTime(trimmed, undefined);
    }
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

const VALID_ENTRY_TYPES: CapitalEntryType[] = [
  'CAPITAL_INJECTION',
  'OWNER_DRAWING',
  'OPENING_CAPITAL',
  'HISTORICAL_DRAWING',
];

export async function GET(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin();
    if (!auth.ok) return auth.response;

    const regionId = getActiveRegionId(request);
    const snapshot = await getBusinessEquitySnapshot(regionId);
    return NextResponse.json(snapshot);
  } catch (error) {
    console.error('Financial equity GET error:', error);
    return NextResponse.json(
      { error: 'Failed to calculate business equity' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin();
    if (!auth.ok) return auth.response;

    const regionId = getActiveRegionId(request);
    const body = await request.json();

    const entryType = String(body.entryType || '').toUpperCase() as CapitalEntryType;
    if (!VALID_ENTRY_TYPES.includes(entryType)) {
      return NextResponse.json(
        { error: 'Invalid capital entry type' },
        { status: 400 }
      );
    }

    const rawAmount = Number(body.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return NextResponse.json(
        { error: 'Amount must be greater than 0' },
        { status: 400 }
      );
    }
    const amount = roundWholeRupees(rawAmount);
    if (amount < 1) {
      return NextResponse.json(
        { error: 'Amount must be at least PKR 1' },
        { status: 400 }
      );
    }

    const userNotes =
      typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
    const entryDate = parseEntryDate(body.date);

    let createdId = '';

    if (entryType === 'CAPITAL_INJECTION' || entryType === 'OWNER_DRAWING') {
      const walletCode = normalizePaymentMethodKey(body.walletCode);
      if (!walletCode || !isSelectablePaymentMethod(walletCode)) {
        return NextResponse.json(
          { error: 'Please select a valid wallet or bank account' },
          { status: 400 }
        );
      }

      const activeWallets = await prisma.bankWallet.findMany({
        where: { isActive: true },
        select: { code: true },
      });
      const allowedCodes = new Set(
        (activeWallets.length > 0 ? activeWallets : DEFAULT_WALLETS).map((w) =>
          normalizePaymentMethodKey(w.code)
        )
      );
      if (!allowedCodes.has(walletCode)) {
        return NextResponse.json(
          { error: 'Selected wallet is not active' },
          { status: 400 }
        );
      }

      const isInjection = entryType === 'CAPITAL_INJECTION';
      const movement = await prisma.bankMovement.create({
        data: {
          type: isInjection ? 'DEPOSIT' : 'WITHDRAWAL',
          fromMethod: isInjection ? null : walletCode,
          toMethod: isInjection ? walletCode : null,
          amount,
          movementDate: entryDate,
          notes: formatOwnerCapitalNote(entryType, userNotes),
          createdBy: auth.session.user.id,
          ...(regionId ? { regionId } : {}),
        },
        select: { id: true },
      });
      createdId = movement.id;
    } else {
      const settingsKey = `${EQUITY_CAPITAL_SETTINGS_PREFIX}${regionId ?? 'GLOBAL'}`;
      const existingSetting = await prisma.systemSettings.findUnique({
        where: { key: settingsKey },
      });
      const entries = parseCapitalEntriesJson(existingSetting?.value);

      const newEntry: CapitalSettingsEntry = {
        id: randomUUID(),
        type: entryType,
        amount,
        date: entryDate.toISOString(),
        notes: userNotes || (entryType === 'OPENING_CAPITAL' ? 'Opening business capital' : 'Historical owner drawing'),
        regionId,
        createdBy: auth.session.user.id,
        createdByName: auth.session.user.name || auth.session.user.email || 'Super Admin',
        createdAt: new Date().toISOString(),
      };
      createdId = newEntry.id;

      const updatedValue = JSON.stringify([newEntry, ...entries]);
      await prisma.systemSettings.upsert({
        where: { key: settingsKey },
        update: {
          value: updatedValue,
          description: 'Owner opening capital and historical drawings for Business Equity tracking',
        },
        create: {
          key: settingsKey,
          value: updatedValue,
          description: 'Owner opening capital and historical drawings for Business Equity tracking',
        },
      });
    }

    const snapshot = await getBusinessEquitySnapshot(regionId);
    return NextResponse.json({ id: createdId, snapshot }, { status: 201 });
  } catch (error) {
    console.error('Financial equity POST error:', error);
    return NextResponse.json(
      { error: 'Failed to save capital entry' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin();
    if (!auth.ok) return auth.response;

    const regionId = getActiveRegionId(request);
    const { searchParams } = new URL(request.url);
    const id = (searchParams.get('id') || '').trim();
    const source = (searchParams.get('source') || '').trim();
    const settingsKeyParam = (searchParams.get('settingsKey') || '').trim();

    if (!id || (source !== 'BANK_MOVEMENT' && source !== 'SETTINGS')) {
      return NextResponse.json(
        { error: 'Valid id and source are required' },
        { status: 400 }
      );
    }

    if (source === 'BANK_MOVEMENT') {
      const existing = await prisma.bankMovement.findFirst({
        where: {
          id,
          ...regionScopedWhere(regionId),
        },
        select: { id: true, type: true, notes: true },
      });

      if (!existing) {
        return NextResponse.json({ error: 'Entry not found' }, { status: 404 });
      }

      const isTaggedCapital =
        (existing.type === 'DEPOSIT' && isOwnerCapitalNote(existing.notes)) ||
        (existing.type === 'WITHDRAWAL' && isOwnerDrawingNote(existing.notes));

      if (!isTaggedCapital) {
        return NextResponse.json(
          { error: 'Only owner capital/drawing movements can be removed from Equity' },
          { status: 400 }
        );
      }

      await prisma.bankMovement.delete({ where: { id: existing.id } });
    } else {
      const expectedBranchKey = regionId
        ? `${EQUITY_CAPITAL_SETTINGS_PREFIX}${regionId}`
        : null;

      if (expectedBranchKey && settingsKeyParam && settingsKeyParam !== expectedBranchKey) {
        return NextResponse.json({ error: 'Forbidden for active branch' }, { status: 403 });
      }

      const candidateRows = await prisma.systemSettings.findMany({
        where: expectedBranchKey
          ? { key: expectedBranchKey }
          : settingsKeyParam && settingsKeyParam.startsWith(EQUITY_CAPITAL_SETTINGS_PREFIX)
            ? { key: settingsKeyParam }
            : { key: { startsWith: EQUITY_CAPITAL_SETTINGS_PREFIX } },
      });

      let deleted = false;
      for (const row of candidateRows) {
        const entries = parseCapitalEntriesJson(row.value);
        const filtered = entries.filter((e) => e.id !== id);
        if (filtered.length !== entries.length) {
          if (filtered.length === 0) {
            await prisma.systemSettings.delete({ where: { key: row.key } });
          } else {
            await prisma.systemSettings.update({
              where: { key: row.key },
              data: { value: JSON.stringify(filtered) },
            });
          }
          deleted = true;
          break;
        }
      }

      if (!deleted) {
        return NextResponse.json({ error: 'Capital entry not found' }, { status: 404 });
      }
    }

    const snapshot = await getBusinessEquitySnapshot(regionId);
    return NextResponse.json({ snapshot });
  } catch (error) {
    console.error('Financial equity DELETE error:', error);
    return NextResponse.json(
      { error: 'Failed to delete capital entry' },
      { status: 500 }
    );
  }
}

