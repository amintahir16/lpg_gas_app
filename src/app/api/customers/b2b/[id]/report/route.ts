import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import {
  b2bItemVariantKey,
  formatB2bItemCylinderLabel,
  formatB2bVariantKeyForReport,
} from '@/lib/b2b-transaction-item-variant';
import { adoptLegacyB2bCustomerIfNeeded, getActiveRegionId, regionScopedWhere } from '@/lib/region';
import {
  isOpeningBalanceTransaction,
  isOpeningDuesTransaction,
  OPENING_DUES_REF,
} from '@/lib/b2b-opening-entries';
import { isBalanceDiscountTransaction, BALANCE_DISCOUNT_REF } from '@/lib/b2b-balance-discount';
import {
  categorizeB2bReportItems,
  computeB2bCylinderHistory,
  computeB2bLedgerTimeline,
  CylinderLineMovement,
  CylinderPeriodStat,
  normalizeZero,
} from '@/lib/b2b-ledger-timeline';
import { billDiscountAmount, displayedSaleDebit } from '@/lib/b2b-bill-discount';
import { formatPaymentMethodLabel } from '@/lib/payment-methods';
import { logoBase64 } from '@/lib/logoBase64';
// Helper function to format currency
function formatCurrency(amount: number): string {
  return `PKR ${amount.toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Helper function to format currency with Rs and rounded to whole numbers (for Out, In, Net Balance columns)
function formatCurrencyRsRounded(amount: number): string {
  const rounded = Math.round(amount);
  const normalized = rounded === 0 ? 0 : rounded;
  const formatted = Math.abs(normalized).toLocaleString('en-PK', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  return normalized < 0 ? `-Rs ${formatted}` : `Rs ${formatted}`;
}

// Helper function to format date (UTC-pinned for YYYY-MM-DD period labels)
function formatDate(dateString: string | Date): string {
  const trimmed = typeof dateString === 'string' ? dateString.trim() : '';
  const isDateOnly = typeof dateString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const date = isDateOnly
    ? new Date(`${trimmed}T00:00:00.000Z`)
    : typeof dateString === 'string'
      ? new Date(dateString)
      : dateString;
  return date.toLocaleDateString('en-PK', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(isDateOnly ? { timeZone: 'UTC' } : {}),
  });
}

function formatReportReference(ref?: string | null): string {
  const t = (ref || '').trim();
  if (!t || t === OPENING_DUES_REF || t === BALANCE_DISCOUNT_REF || t === 'Payment') return '';
  return t;
}

/**
 * Categorize line items into Sale / Buyback / Return.
 * Opening cylinder dues are zero-priced deliveries (customer already holds them).
 * They must never be treated as empty returns — that was flipping Holding Qty negative.
 */
function categorizeItems(
  items: any[],
  transaction?: any,
): {
  saleItems: any[];
  buybackItems: any[];
  returnItems: any[];
} {
  return categorizeB2bReportItems(items, transaction);
}

// Get transaction type display text with unified transaction support
function getTransactionTypeText(transaction: any, cylinderTypeMap?: Map<string, { typeName: string | null, capacity: number | null }>): string {
  // Opening entries (new-customer setup) are labelled explicitly so they are
  // never mistaken for a normal Sale/Return.
  if (isOpeningDuesTransaction(transaction)) return 'Opening Dues';
  if (isOpeningBalanceTransaction(transaction)) return 'Opening Balance';
  if (isBalanceDiscountTransaction(transaction)) return 'Balance Discount';

  const { saleItems, buybackItems, returnItems } = categorizeItems(transaction.items || [], transaction);

  const types: string[] = [];

  if (saleItems.length > 0 && saleItems.some((item: any) => item.pricePerItem && Number(item.pricePerItem) > 0)) {
    if (transaction.paymentStatus === 'FULLY_PAID') {
      types.push('Sale (Paid)');
    } else if (transaction.paymentStatus === 'PARTIAL') {
      types.push('Sale (Partial)');
    } else {
      // Default to Unpaid for explicit UNPAID or null/undefined (legacy/credit)
      types.push('Sale (Unpaid)');
    }
  }

  if (buybackItems.length > 0) {
    types.push('Buyback');
  }

  if (returnItems.length > 0) {
    types.push('Return');
  }

  // If only payment transaction
  if (types.length === 0) {
    if (transaction.transactionType === 'PAYMENT') {
      return 'Payment';
    }
    return transaction.transactionType;
  }

  return types.join(' + ');
}

// Build items description with proper categorization
function buildItemsDescription(transaction: any, cylinderTypeMap?: Map<string, { typeName: string | null, capacity: number | null }>): string {
  // Opening cylinder dues are cylinders the customer already holds (deliveries),
  // recorded at price 0 — describe them as opening dues, not empty returns.
  if (isOpeningDuesTransaction(transaction)) {
    const items = (transaction.items || []).filter((item: any) => item.cylinderType);
    const descriptions = items.map(
      (item: any) => `${formatB2bItemCylinderLabel(item, cylinderTypeMap)} x${item.quantity || 0}`,
    );
    return descriptions.length > 0 ? `Opening Dues: ${descriptions.join(', ')}` : 'Opening Cylinder Dues';
  }
  if (isOpeningBalanceTransaction(transaction)) {
    return 'Opening Balance';
  }
  if (isBalanceDiscountTransaction(transaction)) {
    return 'Balance Discount';
  }

  const { saleItems, buybackItems, returnItems } = categorizeItems(transaction.items || [], transaction);

  const parts: string[] = [];

  // Sale items
  if (saleItems.length > 0) {
    const saleDescriptions = saleItems.map((item: any) => {
      if (item.cylinderType) {
        return `${formatB2bItemCylinderLabel(item, cylinderTypeMap)} x${item.quantity || 0}`;
      } else if (item.productName) {
        let name = item.productName;

        // Check if this is a vaporizer
        const isVaporizer = item.category && item.category.toLowerCase().includes('vaporizer');

        if (!isVaporizer) {
          return `${name} x${item.quantity || 0}`;
        }

        // Add details for split pricing (Usage vs Selling)
        const costPrice = item.costPrice ? Number(item.costPrice) : 0;
        const sellingPrice = item.sellingPrice ? Number(item.sellingPrice) : 0;
        const pricePerItem = Number(item.pricePerItem || 0);

        if (pricePerItem > 0) {
          if (costPrice > 0 && sellingPrice === 0) {
            name += ` (Charged: ${formatCurrencyRsRounded(costPrice)})`;
          } else if (costPrice === 0 && sellingPrice > 0) {
            name += ` (Sold: ${formatCurrencyRsRounded(sellingPrice)})`;
          } else if (costPrice > 0 && sellingPrice > 0) {
            name += ` (Charged: ${formatCurrencyRsRounded(costPrice)}, Sold: ${formatCurrencyRsRounded(sellingPrice)})`;
          }
        } else {
          // Free item
          name += ' (Not Charged)';
        }

        return `${name} x${item.quantity || 0}`;
      }
      return '';
    }).filter(Boolean);

    if (saleDescriptions.length > 0) {
      parts.push(`Sold: ${saleDescriptions.join(', ')}`);
    }
  }

  // Buyback items
  if (buybackItems.length > 0) {
    const buybackDescriptions = buybackItems.map((item: any) => {
      const name = item.cylinderType ? formatB2bItemCylinderLabel(item, cylinderTypeMap) : 'Item';
      const details: string[] = [];
      if (item.remainingKg && Number(item.remainingKg) > 0) {
        details.push(`${Number(item.remainingKg).toFixed(1)}kg`);
      }
      if (item.buybackRate !== null && item.buybackRate !== undefined) {
        details.push(`${(Number(item.buybackRate) * 100).toFixed(0)}%`);
      }
      const detailsStr = details.length > 0 ? ` (${details.join(', ')})` : '';
      return `${name} x${item.quantity || 0}${detailsStr}`;
    });

    parts.push(`Buyback: ${buybackDescriptions.join(', ')}`);
  }

  // Return items
  if (returnItems.length > 0) {
    const returnDescriptions = returnItems.map((item: any) => {
      const name = item.cylinderType ? formatB2bItemCylinderLabel(item, cylinderTypeMap) : 'Item';
      return `${name} x${item.quantity || 0}`;
    });

    parts.push(`Returned: ${returnDescriptions.join(', ')}`);
  }

  // Payment only transaction
  if (parts.length === 0 && transaction.transactionType === 'PAYMENT') {
    return 'Payment Received';
  }

  return parts.join(' | ') || '-';
}

type ReportTimelineSummary = {
  openingBalance: number;
  periodBalanceImpact: number;
  closingBalance: number;
  hasStartDate: boolean;
  hasEndDate: boolean;
};

// Dynamic import to ensure proper loading in Next.js API routes
async function generatePDF(
  customer: any,
  transactions: any[],
  startDate: string | null,
  endDate: string | null,
  timelineSummary: ReportTimelineSummary,
  cylinderTypeMap?: Map<string, { typeName: string | null, capacity: number | null }>,
  cylinderStats?: Map<string, CylinderPeriodStat>
) {
  // Import jsPDF and jspdf-autotable
  const jsPDFModule = await import('jspdf');
  const autoTableModule = await import('jspdf-autotable');

  const jsPDF = jsPDFModule.default;
  const autoTable = autoTableModule.default;
  const doc = new jsPDF();

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // Professional Header with Company Branding
  doc.setFillColor(243, 101, 35);
  doc.rect(0, 0, pageWidth, 39, 'F');

  // Company Logo Area
  doc.setFillColor(255, 255, 255);
  doc.circle(25, 19.5, 12, 'F');
  const imgData = logoBase64.startsWith('data:') ? logoBase64 : `data:image/png;base64,${logoBase64}`;
  doc.addImage(imgData, 'PNG', 15.5, 14.75, 19, 9.5);

  // Report Title
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(24);
  doc.setFont('helvetica', 'bold');
  doc.text('B2B TRANSACTION REPORT', pageWidth / 2, 17, { align: 'center' });

  // Report Details
  doc.setFontSize(12);
  doc.setFont('helvetica', 'normal');
  doc.text(`Customer: ${customer.name}`, pageWidth / 2, 26, { align: 'center' });

  if (startDate && endDate) {
    doc.text(`Period: ${formatDate(startDate)} - ${formatDate(endDate)}`, pageWidth / 2, 33.5, { align: 'center' });
  } else if (startDate) {
    doc.text(`Period: From ${formatDate(startDate)}`, pageWidth / 2, 33.5, { align: 'center' });
  } else if (endDate) {
    doc.text(`Period: Up to ${formatDate(endDate)}`, pageWidth / 2, 33.5, { align: 'center' });
  } else {
    doc.text(`Period: All Time`, pageWidth / 2, 33.5, { align: 'center' });
  }

  // Reset colors
  doc.setTextColor(0, 0, 0);

  // Report Info Box
  doc.setFillColor(248, 249, 250);
  doc.rect(15, 46, pageWidth - 30, 25, 'F');
  doc.setDrawColor(200, 200, 200);
  doc.rect(15, 46, pageWidth - 30, 25, 'S');

  doc.setFontSize(10);
  doc.setTextColor(100, 100, 100);
  doc.text(`Generated: ${new Date().toLocaleDateString('en-PK', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })}`, 20, 56);

  doc.text(`Report ID: RPT-${Date.now().toString().slice(-6)}`, 20, 61);
  doc.text(`Total Transactions: ${transactions.length}`, pageWidth - 25, 56, { align: 'right' });

  // Customer Information Section
  let yPosition = 81;
  doc.setFillColor(52, 73, 94);
  doc.rect(15, yPosition, pageWidth - 30, 8, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('CUSTOMER INFORMATION', 20, yPosition + 6);

  yPosition += 15;

  doc.setTextColor(0, 0, 0);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`Name: ${customer.name}`, 20, yPosition);
  yPosition += 7;
  doc.text(`Contact Person: ${customer.contactPerson}`, 20, yPosition);
  yPosition += 7;
  doc.text(`Phone: ${customer.phone}`, 20, yPosition);
  yPosition += 7;

  if (customer.email) {
    doc.text(`Email: ${customer.email}`, 20, yPosition);
    yPosition += 7;
  }

  if (customer.address) {
    doc.text(`Address: ${customer.address}`, 20, yPosition);
    yPosition += 7;
  }

  yPosition += 14;

  // Transaction History Section
  if (yPosition > pageHeight - 120) {
    doc.addPage();
    yPosition = 20;
  }

  doc.setFillColor(52, 73, 94);
  doc.rect(15, yPosition, pageWidth - 30, 8, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('TRANSACTION HISTORY', 20, yPosition + 6);

  yPosition += 10;

  // Pre-sorted newest-first with running balances from the shared timeline
  const sortedTransactions = transactions;

  const tableData = sortedTransactions.map((transaction, index) => {
    const date = formatDate(transaction.date);
    const method = formatPaymentMethodLabel(transaction.paymentMethod);

    // Build items description with categorization
    const itemsText = buildItemsDescription(transaction, cylinderTypeMap);

    const totalAmount = Number(transaction.totalAmount);

    // Categorize items for proper debit/credit calculation
    const { saleItems, buybackItems } = categorizeItems(transaction.items || [], transaction);

    // Calculate debit (Out) and credit (In)
    let debit = '';
    let credit = '';

    if (transaction.transactionType === 'SALE') {
      // Calculate actual sale amount from sale items
      const saleTotal = saleItems.reduce((sum: number, item: any) => sum + (Number(item.totalPrice) || 0), 0);

      // Calculate buyback credit
      const buybackCredit = buybackItems.reduce(
        (sum: number, item: any) => sum + (Number(item.totalPrice || item.buybackTotal) || 0),
        0
      );

      const debitAmount = displayedSaleDebit({
        saleTotal,
        buybackCredit,
        discount: transaction.discountAmount,
        fallbackTotal: totalAmount,
      });
      if (debitAmount > 0 || saleTotal > 0) {
        debit = formatCurrencyRsRounded(debitAmount);
      }

      // Credit shows only paid amount (buyback credit is already deducted from debit)
      const paidAmount = transaction.paidAmount ? Number(transaction.paidAmount) : 0;

      if (paidAmount > 0) {
        credit = formatCurrencyRsRounded(paidAmount);
      }
    } else if (['PAYMENT', 'ADJUSTMENT', 'CREDIT_NOTE'].includes(transaction.transactionType)) {
      credit = formatCurrencyRsRounded(totalAmount);
    } else if (transaction.transactionType === 'BUYBACK') {
      credit = formatCurrencyRsRounded(totalAmount);
    }

    const netBalance = normalizeZero(-(transaction.runningBalance || 0));

    // Get transaction type text with unified support
    const transactionTypeText = getTransactionTypeText(transaction, cylinderTypeMap);

    return [
      index + 1,
      date,
      method,
      transaction.billSno || '-',
      formatReportReference(transaction.paymentReference),
      transactionTypeText,
      itemsText,
      debit,
      credit,
      formatCurrencyRsRounded(netBalance)
    ];
  });

  // Add total row - calculate Net Transaction Amounts (Debit) and Paid Amounts (Credit)
  const totalOut = sortedTransactions.reduce((sum, t) => {
    if (t.transactionType === 'SALE') {
      // Calculate Net Transaction Amount = Sale Total - Buyback Credit
      const { saleItems, buybackItems } = categorizeItems(t.items || [], t);
      const saleTotal = saleItems.reduce((sSum: number, item: any) => sSum + (Number(item.totalPrice) || 0), 0);
      const buybackCredit = buybackItems.reduce(
        (bSum: number, item: any) => bSum + (Number(item.totalPrice || item.buybackTotal) || 0),
        0
      );
      const netTransactionAmount = saleTotal - buybackCredit - billDiscountAmount(t.discountAmount);

      // If we have sale items, use net amount; otherwise fallback to totalAmount
      return sum + (saleTotal > 0 ? netTransactionAmount : Number(t.totalAmount));
    }
    return sum;
  }, 0);

  const totalIn = sortedTransactions.reduce((sum, t) => {
    // Payment transactions
    if (['PAYMENT', 'ADJUSTMENT', 'CREDIT_NOTE'].includes(t.transactionType)) {
      return sum + Number(t.totalAmount);
    }
    // Pure BUYBACK transactions
    if (t.transactionType === 'BUYBACK') {
      return sum + Number(t.totalAmount);
    }
    // SALE transactions - add only paid amounts (buyback credit is already deducted from debit)
    if (t.transactionType === 'SALE') {
      const paidAmount = t.paidAmount ? Number(t.paidAmount) : 0;
      return sum + paidAmount;
    }
    return sum;
  }, 0);

  const openingDisplayBalance = normalizeZero(-timelineSummary.openingBalance);
  const closingDisplayBalance = normalizeZero(-timelineSummary.closingBalance);

  const openingRowIndex = timelineSummary.hasStartDate ? tableData.length : -1;
  if (timelineSummary.hasStartDate) {
    tableData.push([
      '',
      startDate ? `Before ${formatDate(startDate)}` : '',
      '-',
      '',
      '',
      'Opening Balance',
      'Balance brought forward',
      '',
      '',
      formatCurrencyRsRounded(openingDisplayBalance)
    ]);
  }

  const totalRowIndex = tableData.length;
  tableData.push([
    '',
    '',
    '',
    '',
    '',
    'TOTAL:',
    '',
    formatCurrencyRsRounded(totalOut),
    formatCurrencyRsRounded(totalIn),
    formatCurrencyRsRounded(closingDisplayBalance)
  ]);

  // Add table
  autoTable(doc, {
    head: [['#', 'Date', 'Method', 'Bill No.', 'Ref', 'Type', 'Details', 'Out (-)', 'In (+)', 'Balance']],
    body: tableData,
    startY: yPosition,
    tableWidth: pageWidth - 30,
    styles: {
      fontSize: 7,
      cellPadding: 2,
      lineColor: [200, 200, 200],
      lineWidth: 0.5,
      overflow: 'linebreak'
    },
    headStyles: {
      fillColor: [243, 101, 35],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8
    },
    alternateRowStyles: {
      fillColor: [248, 249, 250]
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },       // #
      1: { cellWidth: 16 },                         // Date
      2: { cellWidth: 16 },                         // Method
      3: { cellWidth: 14 },                         // Bill No.
      4: { cellWidth: 18 },                         // Ref (paper register / check #)
      5: { cellWidth: 20 },                         // Type
      6: { cellWidth: 38 },                         // Details
      7: { halign: 'right', cellWidth: 16 },        // Out (-)
      8: { halign: 'right', cellWidth: 16 },        // In (+)
      9: { halign: 'right', cellWidth: 18 }         // Balance
    },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      if (openingRowIndex !== -1 && data.row.index === openingRowIndex) {
        data.cell.styles.fillColor = [238, 242, 247];
        data.cell.styles.fontStyle = 'italic';
        data.cell.styles.textColor = [52, 73, 94];
      } else if (data.row.index === totalRowIndex) {
        data.cell.styles.fillColor = [241, 243, 245];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [33, 37, 41];
      }
    },
    margin: { left: 15, right: 15, bottom: 35 }
  });



  // Cylinder History Section
  const historyY = (doc as any).lastAutoTable?.finalY || yPosition;

  const historyData: string[][] = [];

  if (cylinderStats && cylinderStats.size > 0) {
    cylinderStats.forEach((stats, type) => {
      if (
        stats.openingHeld !== 0 ||
        stats.delivered > 0 ||
        stats.returned > 0 ||
        stats.buyback > 0 ||
        stats.held !== 0
      ) {
        const typeName = formatB2bVariantKeyForReport(type, cylinderTypeMap);
        const row = timelineSummary.hasStartDate
          ? [
              typeName,
              stats.openingHeld.toString(),
              stats.delivered.toString(),
              stats.returned.toString(),
              stats.held.toString(),
            ]
          : [
              typeName,
              stats.delivered.toString(),
              stats.returned.toString(),
              stats.held.toString(),
            ];

        historyData.push(row);
      }
    });
  }

  if (historyData.length > 0) {
    if (historyY > pageHeight - 90) {
      doc.addPage();
      yPosition = 20;
    } else {
      yPosition = historyY + 5;
    }

    // Section Header
    doc.setFillColor(52, 73, 94);
    doc.rect(15, yPosition, pageWidth - 30, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(14);
    doc.setFont('helvetica', 'bold');
    doc.text('CYLINDER HISTORY', 20, yPosition + 6);
    if (timelineSummary.hasStartDate || timelineSummary.hasEndDate) {
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal');
      const scopeLabel =
        startDate && endDate
          ? `Period: ${formatDate(startDate)} - ${formatDate(endDate)}`
          : startDate
            ? `From ${formatDate(startDate)}`
            : `Up to ${formatDate(endDate!)}`;
      doc.text(scopeLabel, pageWidth - 20, yPosition + 5.8, { align: 'right' });
    }

    yPosition += 10;

    const historyHeader = timelineSummary.hasStartDate
      ? ['Type', 'Opening Held', 'Delivered', 'Returned', 'Holding Qty']
      : ['Type', 'Delivered', 'Returned', 'Holding Qty'];

    const historyColumnStyles: Parameters<typeof autoTable>[1]['columnStyles'] = timelineSummary.hasStartDate
      ? {
          0: { halign: 'left', cellWidth: 84 },
          1: { cellWidth: 24 },
          2: { cellWidth: 22 },
          3: { cellWidth: 22 },
          4: { fontStyle: 'bold', cellWidth: 28 },
        }
      : {
          0: { halign: 'left', cellWidth: 110 },
          1: { cellWidth: 20 },
          2: { cellWidth: 20 },
          3: { fontStyle: 'bold', cellWidth: 30 },
        };

    autoTable(doc, {
      head: [historyHeader],
      body: historyData,
      startY: yPosition,
      tableWidth: pageWidth - 30,
      styles: {
        fontSize: 8,
        cellPadding: 3,
        lineColor: [200, 200, 200],
        lineWidth: 0.5,
        overflow: 'linebreak',
        halign: 'center'
      },
      headStyles: {
        fillColor: [52, 73, 94], // Matching Transaction History Header
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 9
      },
      alternateRowStyles: {
        fillColor: [248, 249, 250]
      },
      columnStyles: historyColumnStyles,
      margin: { left: 15, right: 15, bottom: 35 }
    });

    yPosition = (doc as any).lastAutoTable?.finalY + 5;
  } else {
    yPosition = historyY + 5;
  }

  // Financial Summary Section check page break
  const boxHeight = timelineSummary.hasStartDate ? 94 : 68;
  if (yPosition > pageHeight - (boxHeight + 48)) {
    doc.addPage();
    yPosition = 20;
  }

  // Summary Header
  doc.setFillColor(155, 89, 182);
  doc.rect(15, yPosition, pageWidth - 30, 8, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('FINANCIAL SUMMARY', 20, yPosition + 6);

  yPosition += 10;

  // Summary Box - Financial
  doc.setFillColor(248, 249, 250);
  doc.rect(15, yPosition, pageWidth - 30, boxHeight, 'F');
  doc.setDrawColor(200, 200, 200);
  doc.rect(15, yPosition, pageWidth - 30, boxHeight, 'S');

  // Date Range Info
  doc.setTextColor(100, 100, 100);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  const dateRangeText =
    startDate && endDate
      ? `Summary for Period: ${formatDate(startDate)} - ${formatDate(endDate)}`
      : startDate
        ? `Summary from ${formatDate(startDate)}`
        : endDate
          ? `Summary up to ${formatDate(endDate)}`
          : 'Summary for All Time';
  doc.text(dateRangeText, 25, yPosition + 10);

  const openingDisplay = openingDisplayBalance;
  const periodNetDisplay = normalizeZero(-timelineSummary.periodBalanceImpact);
  const closingDisplay = closingDisplayBalance;

  const setBalanceColor = (val: number) => {
    if (val < 0) doc.setTextColor(231, 76, 60);
    else if (val > 0) doc.setTextColor(39, 174, 96);
    else doc.setTextColor(44, 62, 80);
  };

  if (timelineSummary.hasStartDate) {
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('Total Transactions:', 25, yPosition + 21);
    doc.setFont('helvetica', 'normal');
    doc.text(`${transactions.length}`, pageWidth - 25, yPosition + 21, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.text('Opening Balance (B/F):', 25, yPosition + 31);
    doc.setFont('helvetica', 'normal');
    setBalanceColor(openingDisplay);
    doc.text(formatCurrencyRsRounded(openingDisplay), pageWidth - 25, yPosition + 31, { align: 'right' });

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('Total Out (-):', 25, yPosition + 41);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(231, 76, 60);
    doc.text(formatCurrencyRsRounded(totalOut), pageWidth - 25, yPosition + 41, { align: 'right' });

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('Total In (+):', 25, yPosition + 51);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(39, 174, 96);
    doc.text(formatCurrencyRsRounded(totalIn), pageWidth - 25, yPosition + 51, { align: 'right' });

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('Period Net Change:', 25, yPosition + 61);
    doc.setFont('helvetica', 'normal');
    setBalanceColor(periodNetDisplay);
    const periodNetText =
      periodNetDisplay > 0
        ? `+${formatCurrencyRsRounded(periodNetDisplay)}`
        : formatCurrencyRsRounded(periodNetDisplay);
    doc.text(periodNetText, pageWidth - 25, yPosition + 61, { align: 'right' });

    doc.setDrawColor(210, 210, 210);
    doc.line(25, yPosition + 68, pageWidth - 25, yPosition + 68);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0, 0, 0);
    const closingLabel = endDate
      ? `Closing Balance (as of ${formatDate(endDate)}):`
      : 'Closing Balance:';
    doc.text(closingLabel, 25, yPosition + 80);
    setBalanceColor(closingDisplay);
    doc.text(formatCurrencyRsRounded(closingDisplay), pageWidth - 25, yPosition + 80, { align: 'right' });

    doc.setTextColor(100, 100, 100);
    doc.setFontSize(8);
    doc.setFont('helvetica', 'italic');
    const balanceStatusText = closingDisplay < 0
      ? 'Customer owes you'
      : closingDisplay > 0
        ? 'Customer has credit'
        : 'Balance settled';
    doc.text(balanceStatusText, 25, yPosition + 88);
  } else {
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');

    doc.text('Total Transactions:', 25, yPosition + 22);
    doc.setFont('helvetica', 'normal');
    doc.text(`${transactions.length}`, pageWidth - 25, yPosition + 22, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.text('Total Out (-):', 25, yPosition + 32);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(231, 76, 60);
    doc.text(formatCurrencyRsRounded(totalOut), pageWidth - 25, yPosition + 32, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 0, 0);
    doc.text('Total In (+):', 25, yPosition + 42);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(39, 174, 96);
    doc.text(formatCurrencyRsRounded(totalIn), pageWidth - 25, yPosition + 42, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(0, 0, 0);
    const closingLabel = endDate
      ? `Closing Balance (as of ${formatDate(endDate)}):`
      : 'Net Balance:';
    doc.text(closingLabel, 25, yPosition + 55);
    setBalanceColor(closingDisplay);
    doc.text(formatCurrencyRsRounded(closingDisplay), pageWidth - 25, yPosition + 55, { align: 'right' });

    doc.setTextColor(100, 100, 100);
    doc.setFontSize(8);
    doc.setFont('helvetica', 'italic');
    const balanceStatusText = closingDisplay < 0
      ? 'Customer owes you'
      : closingDisplay > 0
        ? 'Customer has credit'
        : 'Balance settled';
    doc.text(balanceStatusText, 25, yPosition + 62);
  }

  // Add Footer to All Pages
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const footerY = pageHeight - 25; // Moved up to fit more lines

    doc.setTextColor(150, 150, 150);
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');

    doc.text('This report was generated automatically by Flamora Gas Management System', pageWidth / 2, footerY, { align: 'center' });
    doc.text(`Page ${i} of ${pageCount} | Confidential Document`, pageWidth / 2, footerY + 5, { align: 'center' });

    // Developer Credits
    doc.setFontSize(7);
    doc.setTextColor(180, 180, 180);
    doc.text('Software by AMIN TAHIR', pageWidth / 2, footerY + 12, { align: 'center' });
    doc.text('Contact No: 03339109535', pageWidth / 2, footerY + 16, { align: 'center' });
  }

  return doc;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN' && session.user.role !== 'DELIVERY_GUY')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const regionId = getActiveRegionId(request);
    const { id: customerId } = await params;
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    await adoptLegacyB2bCustomerIfNeeded(customerId, regionId);

    // Fetch customer (region-scoped)
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, type: 'B2B', ...regionScopedWhere(regionId) },
      select: {
        name: true,
        contactPerson: true,
        phone: true,
        email: true,
        address: true,
      }
    });

    if (!customer) {
      return NextResponse.json({ error: 'Customer not found' }, { status: 404 });
    }

    // Get ALL non-voided transactions to build a deterministic chronological timeline (region-scoped)
    const allTransactions = await prisma.b2BTransaction.findMany({
      where: { customerId, voided: false, ...regionScopedWhere(regionId) },
      include: {
        items: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const timeline = computeB2bLedgerTimeline(allTransactions, { startDate, endDate });
    const transactionsWithBalance = timeline.filteredNewestFirst;

    // Build cylinder type mapping for proper display names
    const uniqueCylinderTypes = new Set<string>();
    // Use allTransactions to ensure we capture types for historical holdings as well
    allTransactions.forEach(transaction => {
      transaction.items?.forEach((item: any) => {
        if (item.cylinderType) {
          uniqueCylinderTypes.add(item.cylinderType);
        }
      });
    });

    const cylinderTypeMap = new Map<string, { typeName: string | null, capacity: number | null }>();

    if (uniqueCylinderTypes.size > 0) {
      const cylinders = await prisma.cylinder.findMany({
        where: {
          cylinderType: { in: Array.from(uniqueCylinderTypes) },
          ...regionScopedWhere(regionId),
        },
        select: {
          cylinderType: true,
          typeName: true,
          capacity: true
        }
      });

      cylinders.forEach(cylinder => {
        if (!cylinderTypeMap.has(cylinder.cylinderType)) {
          cylinderTypeMap.set(cylinder.cylinderType, {
            typeName: cylinder.typeName,
            capacity: cylinder.capacity ? Number(cylinder.capacity) : null
          });
        }
      });

      uniqueCylinderTypes.forEach(type => {
        if (!cylinderTypeMap.has(type)) {
          cylinderTypeMap.set(type, { typeName: null, capacity: null });
        }
      });
    }

    // Calculate period-aware cylinder movement + cumulative Holding Qty up to endDate
    const mapLines = (
      items: Array<{
        cylinderType?: string | null;
        cylinderVariantKey?: string | null;
        quantity?: unknown;
        remainingKg?: unknown;
        totalPrice?: unknown;
        buybackTotal?: unknown;
      }>
    ): CylinderLineMovement[] =>
      items.reduce<CylinderLineMovement[]>((acc, item) => {
        const variantKey = b2bItemVariantKey(item);
        if (!variantKey) return acc;
        acc.push({
          variantKey,
          quantity: item.quantity ? Number(item.quantity) : 0,
          remainingKg: item.remainingKg ? Number(item.remainingKg) : 0,
          totalPrice: Number(item.totalPrice || item.buybackTotal) || 0,
        });
        return acc;
      }, []);

    const cylinderStats = computeB2bCylinderHistory(
      allTransactions,
      { startDate, endDate },
      (transaction) => {
        const { saleItems, buybackItems, returnItems } = categorizeItems(
          transaction.items || [],
          transaction
        );
        return {
          deliveries: mapLines(saleItems),
          buybacks: mapLines(buybackItems),
          returns: mapLines(returnItems),
        };
      }
    );

    // Holding Qty = Delivered − Returned (opening dues count as Delivered).
    // Generate PDF
    const doc = await generatePDF(
      customer,
      transactionsWithBalance,
      startDate,
      endDate,
      {
        openingBalance: timeline.openingBalance,
        periodBalanceImpact: timeline.periodBalanceImpact,
        closingBalance: timeline.closingBalance,
        hasStartDate: timeline.hasStartDate,
        hasEndDate: timeline.hasEndDate,
      },
      cylinderTypeMap,
      cylinderStats
    );

    // Generate PDF buffer
    const pdfBlob = doc.output('blob');
    const pdfBuffer = Buffer.from(await pdfBlob.arrayBuffer());

    // Return PDF
    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="B2B-Transaction-Report-${customer.name.replace(/\s+/g, '_')}-${new Date().toISOString().split('T')[0]}.pdf"`,
      },
    });

  } catch (error) {
    console.error('Error generating B2B transaction report:', error);
    return NextResponse.json(
      { error: 'Failed to generate transaction report' },
      { status: 500 }
    );
  }
}
