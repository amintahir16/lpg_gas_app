import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { logActivity, ActivityAction } from '@/lib/activityLogger';
import { notifyUserActivity } from '@/lib/superAdminNotifier';
import { getActiveRegionId, regionScopedWhere, withRegionScope } from '@/lib/region';
import { requireAdmin, requireCustomerAccess, clampLimit } from '@/lib/apiAuth';
import { buildCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { isOpeningDuesSaleItem, isOpeningDuesTransaction } from '@/lib/b2b-opening-entries';
import { isB2bReturnOrBuybackLine } from '@/lib/dashboard-sales-activities';
import { calculateGasLineProfit } from '@/lib/gas-profit';
import { billDiscountAmount } from '@/lib/b2b-bill-discount';
import { b2bBalanceDiscountWhere, sumBalanceDiscountProfitDeduction } from '@/lib/b2b-balance-discount';
import { getCapacityFromTypeString } from '@/lib/cylinder-utils';
import {
  getDailyB2BCustomerActivityAndReturns,
  hasStagnantCylinderHoldings,
  hasStagnantUnpaidBalance,
} from '@/lib/b2b-activity-cache';
import {
  locationBelongsToB2bCustomer,
  prismaB2bCustomerExactLocationClauses,
} from '@/lib/b2b-customer-cylinder-location';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireCustomerAccess();
    if (!auth.ok) return auth.response;
    const regionId = getActiveRegionId(request);
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || '';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const limit = clampLimit(searchParams.get('limit'), 30);
    const type = searchParams.get('type') || 'B2B';

    // New Filters
    const filterStatus = searchParams.get('status') || 'ALL'; // 'ACTIVE' | 'INACTIVE' | 'ALL'
    const filterType = searchParams.get('customerType') || 'ALL'; // 'INDUSTRIAL' | 'RESTAURANT' | 'ALL'

    // Sorting
    const sortBy = searchParams.get('sortBy') || 'createdAt'; // 'RECEIVABLES' | 'CYLINDERS' | 'NAME' | 'createdAt'
    const sortOrder = (searchParams.get('sortOrder') || 'desc') as 'asc' | 'desc';

    const skip = (page - 1) * limit;

    // 1. Base Filter (Search & Type) — scope by active region.
    const whereClause: any = {
      type: type,
      ...regionScopedWhere(regionId),
    };

    if (search) {
      whereClause.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { contactPerson: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (filterType !== 'ALL') {
      whereClause.notes = {
        contains: `Customer Type: ${filterType}`,
        mode: 'insensitive',
      };
    }

    // 1. Fetch matching customers and get daily cached active customer IDs (runs at most ONCE a day)
    // Only active (non-archived) customers are included
    whereClause.isActive = true;
    whereClause.isArchived = false;

    const [allCustomers, activitySets] = await Promise.all([
      prisma.customer.findMany({
        where: whereClause,
        select: {
          id: true,
          name: true,
          contactPerson: true,
          phone: true,
          email: true,
          notes: true,
          ledgerBalance: true,
          domestic118kgDue: true,
          standard15kgDue: true,
          commercial454kgDue: true,
          address: true,
          creditLimit: true,
          paymentTermsDays: true,
          marginCategoryId: true,
          createdAt: true,
          isActive: true,
          isArchived: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      getDailyB2BCustomerActivityAndReturns(regionId),
    ]);
    const { activeCustomerIds } = activitySets;

    // --- Helper for Holdings Calculation ---
    const getHoldings = async (targetCustomers: { id: string, name: string }[]) => {
      if (targetCustomers.length === 0) return { map: {}, types: new Set<string>() };

      const customerIds = targetCustomers.map(c => c.id);

      const locationMatches = targetCustomers.flatMap((c) =>
        prismaB2bCustomerExactLocationClauses(c.name),
      );
      const idMatches = customerIds.map(id => ({
        location: { contains: id }
      }));

      const assignedCylinders = await prisma.cylinder.findMany({
        where: {
          currentStatus: 'WITH_CUSTOMER',
          ...regionScopedWhere(regionId),
          OR: [
            { cylinderRentals: { some: { customerId: { in: customerIds }, status: 'ACTIVE' } } },
            { heldByCustomerId: { in: customerIds } },
            ...idMatches,
            ...locationMatches
          ]
        },
        select: {
          cylinderType: true,
          typeName: true,
          capacity: true,
          heldByCustomerId: true,
          cylinderRentals: { where: { status: 'ACTIVE' }, select: { customerId: true } },
          location: true
        }
      });

      const map: Record<string, Record<string, number>> = {};
      const types = new Set<string>();

      assignedCylinders.forEach(cyl => {
        let holderId =
          cyl.heldByCustomerId && customerIds.includes(cyl.heldByCustomerId)
            ? cyl.heldByCustomerId
            : cyl.cylinderRentals.find((r) => customerIds.includes(r.customerId))?.customerId;

        if (!holderId) {
          const foundCustomer = targetCustomers.find((c) =>
            locationBelongsToB2bCustomer(cyl.location, c),
          );
          if (foundCustomer) holderId = foundCustomer.id;
        }

        if (holderId) {
          if (!map[holderId]) map[holderId] = {};

          const key = buildCylinderVariantKey({
            cylinderType: cyl.cylinderType,
            typeName: cyl.typeName,
            capacity: cyl.capacity != null ? Number(cyl.capacity) : null,
          });

          map[holderId][key] = (map[holderId][key] || 0) + 1;
          types.add(key);
        }
      });
      return { map, types };
    };

    // 2. Filter by status: Active = transaction in last 7 days; Inactive = no transaction in 7 days; Stagnant = debt + no transaction in 7 days; No Return = dues older than 7 days with no return in that window
    let filteredCustomers = allCustomers;
    let precomputedHoldings: Awaited<ReturnType<typeof getHoldings>> | null = null;

    if (filterStatus === 'ACTIVE') {
      filteredCustomers = allCustomers.filter((c) => c.isActive && activeCustomerIds.has(c.id));
    } else if (filterStatus === 'INACTIVE') {
      filteredCustomers = allCustomers.filter((c) => !c.isActive || !activeCustomerIds.has(c.id));
    } else if (filterStatus === 'STAGNANT') {
      filteredCustomers = allCustomers.filter((c) =>
        hasStagnantUnpaidBalance(c.id, c.ledgerBalance, activitySets, c.createdAt)
      );
    } else if (filterStatus === 'NO_RETURN') {
      precomputedHoldings = await getHoldings(allCustomers.map((c) => ({ id: c.id, name: c.name })));
      filteredCustomers = allCustomers.filter((c) => {
        const holdings = precomputedHoldings!.map[c.id] || {};
        const total = Object.values(holdings).reduce((sum, count) => sum + count, 0);
        const dues = total > 0 ? total : (c.domestic118kgDue || 0) + (c.standard15kgDue || 0) + (c.commercial454kgDue || 0);
        return hasStagnantCylinderHoldings(c.id, dues > 0, activitySets);
      });
    }

    // 4. Calculate Summary Statistics (On Filtered Data)
    const totalCustomers = filteredCustomers.length;

    const totalReceivables = filteredCustomers.reduce((sum, c) => {
      // Only count positive balance (Customer owes us)
      return sum + (Number(c.ledgerBalance) > 0 ? Number(c.ledgerBalance) : 0);
    }, 0);

    // Calculate Total Profit for ALL filtered customers
    // This is an expensive operation so we try to be efficient by fetching only necessary fields
    // We need all SALE transactions for the filtered customers

    // First, get all customer IDs efficiently
    const allCustomerIds = filteredCustomers.map(c => c.id);

    // Fetch all SALE transactions for these customers with their items
    // Minimal selection for performance
    const profitTransactions = await prisma.b2BTransaction.findMany({
      where: {
        customerId: { in: allCustomerIds },
        transactionType: 'SALE',
        voided: false,
        ...regionScopedWhere(regionId),
      },
      select: {
        customerId: true,
        notes: true,
        paymentReference: true,
        totalAmount: true,
        discountAmount: true,
        transactionType: true,
        items: {
          select: {
            quantity: true,
            cylinderType: true,
            pricePerItem: true, // Selling Price
            totalPrice: true,
            costPrice: true,
            returnedCondition: true,
            remainingKg: true,
            buybackRate: true,
            // We need to know if it's an accessory or gas item. 
            // CylinderType exists = Gas, else Accessory
          }
        }
      }
    });

    // Create a map of customer margin categories for quick lookup
    // filteredCustomers already has marginCategoryId. We need the actual margin values.
    // Let's fetch all margin categories once and map them.
    const uniqueMarginCategoryIds = Array.from(new Set(filteredCustomers.map(c => c.marginCategoryId).filter(Boolean)));
    const marginCategories = await prisma.marginCategory.findMany({
      where: { id: { in: uniqueMarginCategoryIds as string[] } },
      select: { id: true, marginPerKg: true }
    });

    const marginMap = new Map();
    marginCategories.forEach(mc => {
      marginMap.set(mc.id, Number(mc.marginPerKg));
    });

    // Map filtered customers to their margin category ID for O(1) lookup during transaction iteration
    const customerMarginMap = new Map();
    filteredCustomers.forEach(c => {
      customerMarginMap.set(c.id, c.marginCategoryId);
    });

    let totalProfit = 0;

    profitTransactions.forEach(tx => {
      // Opening cylinder dues are holdings setup — no margin profit
      if (isOpeningDuesTransaction(tx)) return;

      const marginCategoryId = customerMarginMap.get(tx.customerId);
      const marginPerKg = marginCategoryId ? (marginMap.get(marginCategoryId) || 0) : 0;

      tx.items.forEach(item => {
        if (isOpeningDuesSaleItem(tx, item)) return;
        if (isB2bReturnOrBuybackLine(item)) return;

        const itemQty = Number(item.quantity);

        if (item.cylinderType) {
          // Realized gas profit when cost is stored; margin fallback for older rows
          let capacity = getCapacityFromTypeString(item.cylinderType) || 15;
          if (!(capacity > 0)) {
            const match = item.cylinderType.match(/(\d+)(?:_(\d+))?/);
            if (match) {
              const whole = match[1];
              const decimal = match[2];
              capacity = decimal ? parseFloat(`${whole}.${decimal}`) : parseFloat(whole);
            } else if (item.cylinderType.includes('kg')) {
              const customMatch = item.cylinderType.match(/(\d+(?:\.\d+)?)kg/);
              if (customMatch) {
                capacity = parseFloat(customMatch[1]);
              }
            }
          }

          totalProfit += calculateGasLineProfit({
            pricePerItem: Number(item.pricePerItem),
            quantity: itemQty,
            costPrice: Number(item.costPrice || 0),
            capacityKg: capacity,
            marginPerKg,
          });

        } else {
          // Accessory Item: Profit = (Selling - Cost) * Qty
          const sellingPrice = Number(item.pricePerItem);
          const costPrice = Number(item.costPrice || 0);

          if (costPrice > 0) {
            totalProfit += (sellingPrice - costPrice) * itemQty;
          } else {
            // Fallback: 20% margin
            totalProfit += (sellingPrice * 0.20) * itemQty;
          }
        }
      });
      totalProfit -= billDiscountAmount(tx.discountAmount);
    });

    const discountTransactions = await prisma.b2BTransaction.findMany({
      where: b2bBalanceDiscountWhere({
        customerId: { in: allCustomerIds },
        ...regionScopedWhere(regionId),
      }),
      select: { totalAmount: true },
    });
    totalProfit -= sumBalanceDiscountProfitDeduction(discountTransactions);

    // One holdings scan for sort (if needed), page rows, and summary cards
    const allHoldingsData =
      precomputedHoldings ||
      (await getHoldings(filteredCustomers.map((c) => ({ id: c.id, name: c.name }))));

    // 5. Apply Manual Sorting
    if (sortBy === 'RECEIVABLES') {
      filteredCustomers.sort((a, b) => {
        const valA = Number(a.ledgerBalance);
        const valB = Number(b.ledgerBalance);
        return sortOrder === 'asc' ? valA - valB : valB - valA;
      });
    } else if (sortBy === 'CYLINDERS') {
      filteredCustomers.sort((a, b) => {
        const holdingsA = allHoldingsData.map[a.id] || {};
        const holdingsB = allHoldingsData.map[b.id] || {};

        const totalA = Object.values(holdingsA).reduce((sum, count) => sum + count, 0);
        const totalB = Object.values(holdingsB).reduce((sum, count) => sum + count, 0);

        return sortOrder === 'asc' ? totalA - totalB : totalB - totalA;
      });
    } else if (sortBy === 'NAME') {
      filteredCustomers.sort((a, b) => {
        return sortOrder === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name);
      });
    } else {
      // Default/createdAt sort
      filteredCustomers.sort((a, b) => {
        const dateA = new Date(a.createdAt).getTime();
        const dateB = new Date(b.createdAt).getTime();
        return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
      });
    }

    // 6. Pagination
    const pages = Math.ceil(totalCustomers / limit);
    const paginatedCustomers = filteredCustomers.slice(skip, skip + limit);

    // 7. Reuse holdings for page + summary; type defs via groupBy (same keys as distinct findMany)
    const pageHoldings = {
      map: Object.fromEntries(
        paginatedCustomers.map((c) => [c.id, allHoldingsData.map[c.id] || {}])
      ),
      types: allHoldingsData.types,
    };

    const cylinderDefinitions = await prisma.cylinder.groupBy({
      by: ['cylinderType', 'typeName', 'capacity'],
      where: { ...regionScopedWhere(regionId) },
      _count: { id: true },
    });

    // Create Type Definitions Map for Frontend — one entry per (enum + typeName + capacity)
    const typeDefinitions: Record<string, { name: string; capacity: number }> = {};
    cylinderDefinitions.forEach(def => {
      const variantKey = buildCylinderVariantKey({
        cylinderType: def.cylinderType,
        typeName: def.typeName,
        capacity: def.capacity != null ? Number(def.capacity) : null,
      });

      let displayName = 'Cylinder';
      if (def.typeName && def.typeName.trim().toLowerCase() !== 'cylinder') {
        displayName = def.typeName.trim();
      } else {
        const upperType = def.cylinderType.toUpperCase();
        if (upperType.includes('DOMESTIC')) displayName = 'Domestic';
        else if (upperType.includes('STANDARD')) displayName = 'Standard';
        else if (upperType.includes('COMMERCIAL')) displayName = 'Commercial';
      }

      const capNum = def.capacity != null ? Number(def.capacity) : 0;
      typeDefinitions[variantKey] = {
        name: displayName,
        capacity: capNum,
      };
    });

    // Global cylinder summary from the same holdings map (equivalent type counts)
    const totalCylindersSummary: Record<string, number> = {};
    for (const customer of filteredCustomers) {
      const holdings = allHoldingsData.map[customer.id] || {};
      for (const [key, count] of Object.entries(holdings)) {
        totalCylindersSummary[key] = (totalCylindersSummary[key] || 0) + count;
      }
    }

    let totalCylindersCount = Object.values(totalCylindersSummary).reduce((a, b) => a + b, 0);

    // Enrich Paginated Customers with Holdings
    // For each customer, merge their specific physical holdings with their specific legacy dues
    const finalCustomers = paginatedCustomers.map(c => {
      const physicalHoldings = pageHoldings.map[c.id] || {};
      const mergedHoldings: Record<string, number> = { ...physicalHoldings };
      const isActiveStatus = c.isActive && activeCustomerIds.has(c.id);
      const totalHoldings = Object.values(mergedHoldings).reduce((sum, count) => sum + count, 0);
      const totalCylindersDue =
        totalHoldings > 0
          ? totalHoldings
          : (c.domestic118kgDue || 0) + (c.standard15kgDue || 0) + (c.commercial454kgDue || 0);

      const hasStagnantCylinders = hasStagnantCylinderHoldings(
        c.id,
        totalCylindersDue > 0,
        activitySets,
      );

      return {
        ...c,
        isActive: isActiveStatus,
        isStagnant: hasStagnantUnpaidBalance(c.id, c.ledgerBalance, activitySets, c.createdAt),
        hasStagnantCylinders,
        holdings: mergedHoldings
      };
    });

    const uniqueCylinderTypes = Array.from(
      new Set([...pageHoldings.types, ...Object.keys(totalCylindersSummary)]),
    ).sort((a, b) => {
      const da = typeDefinitions[a];
      const db = typeDefinitions[b];
      if (da && db) {
        if (da.capacity !== db.capacity) return da.capacity - db.capacity;
        return da.name.localeCompare(db.name);
      }
      if (da && !db) return -1;
      if (!da && db) return 1;
      return a.localeCompare(b);
    });

    return NextResponse.json({
      customers: finalCustomers,
      cylinderTypes: uniqueCylinderTypes,
      typeDefinitions, // Return definitions
      pagination: {
        page,
        limit,
        total: totalCustomers,
        pages,
      },
      summary: {
        totalCustomers,
        totalReceivables,
        totalCylinders: totalCylindersCount,
        cylinderBreakdown: totalCylindersSummary,
        totalProfit
      }
    });

  } catch (error) {
    console.error('Error fetching B2B customers:', error);
    return NextResponse.json(
      { error: 'Failed to fetch B2B customers' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);

    const body = await request.json();
    const {
      name,
      contactPerson,
      email,
      phone,
      address,
      creditLimit,
      paymentTermsDays,
      notes,
      customerType,
      type = 'B2B',
      marginCategoryId
    } = body;

    // Combine customer type with notes
    const combinedNotes = customerType ?
      `Customer Type: ${customerType}${notes ? ` | ${notes}` : ''}` :
      notes;

    const customer = await prisma.customer.create({
      data: withRegionScope({
        name,
        contactPerson,
        email,
        phone,
        address,
        creditLimit: creditLimit ? parseFloat(creditLimit) : 0,
        paymentTermsDays: paymentTermsDays ? parseInt(paymentTermsDays) : 30,
        notes: combinedNotes,
        type,
        createdBy: session.user.id,
        marginCategoryId: marginCategoryId || null,
      }, regionId),
    });

    try {
      const link = `/customers/b2b/${customer.id}`;
      await logActivity({
        userId: session.user.id,
        action: ActivityAction.B2B_CUSTOMER_CREATED,
        entityType: 'B2B_CUSTOMER',
        entityId: customer.id,
        details: `Created B2B customer "${customer.name}" • Phone: ${customer.phone}`,
        link,
        regionId,
        metadata: {
          customerId: customer.id,
          customerName: customer.name,
          phone: customer.phone,
          customerType,
        },
      });
      await notifyUserActivity({
        actorId: session.user.id,
        actorName: session.user.name || session.user.email || 'A user',
        title: 'New B2B customer added',
        message: `${session.user.name || session.user.email} added B2B customer "${customer.name}".`,
        link,
        priority: 'MEDIUM',
        regionId,
        metadata: {
          domain: 'B2B_CUSTOMER',
          customerId: customer.id,
          customerName: customer.name,
        },
      });
    } catch (sideEffectError) {
      console.error('B2B customer create side effects failed:', sideEffectError);
    }

    return NextResponse.json(customer, { status: 201 });
  } catch (error) {
    console.error('Error creating B2B customer:', error);
    return NextResponse.json(
      { error: 'Failed to create B2B customer' },
      { status: 500 }
    );
  }
}
