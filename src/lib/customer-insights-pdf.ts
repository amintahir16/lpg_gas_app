import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  CustomerCohort,
  CustomerValueTier,
  ScoredCustomerInsight,
} from '@/lib/customer-value-scoring';

export interface CustomerInsightsPdfSummary {
  totalCustomers: number;
  b2bCount: number;
  b2cCount: number;
  byTier: Record<CustomerValueTier, number>;
  atRiskReceivables: number;
  vipRevenueSharePct: number;
  totalOut: number;
  totalIn: number;
  totalReceivables: number;
  totalDelivered: number;
  totalReturned: number;
  totalHoldings: number;
}

export interface CustomerInsightsPdfInput {
  periodLabel: string;
  branchName?: string | null;
  cohortFilter: 'ALL' | CustomerCohort;
  tierFilter: 'ALL' | CustomerValueTier;
  canViewProfit: boolean;
  generatedAt?: string;
  summary: CustomerInsightsPdfSummary;
  customers: Array<
    Omit<ScoredCustomerInsight, 'realizedProfit'> & { realizedProfit: number | null }
  >;
}

const TIER_LABEL: Record<CustomerValueTier, string> = {
  VIP: 'VIP',
  CORE: 'Core',
  AT_RISK: 'Pay/Asset Risk',
  LOW_PRIORITY: 'Low Priority',
  NEW: 'New',
};

function formatRs(value: number): string {
  return new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Math.round(value || 0));
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-PK', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function buildCustomerInsightsPdf(input: CustomerInsightsPdfInput): Blob {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = 14;

  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('Customer Insights & Value Ranking Report', pageWidth / 2, y, { align: 'center' });
  y += 6.5;

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  const cohortLabel =
    input.cohortFilter === 'ALL'
      ? 'All (B2B & B2C)'
      : input.cohortFilter === 'B2B'
        ? 'B2B Industries'
        : 'B2C Homes';
  const tierLabel = input.tierFilter === 'ALL' ? 'All Tiers' : TIER_LABEL[input.tierFilter];
  const generated = formatWhen(input.generatedAt || new Date().toISOString());

  doc.text(
    [
      input.branchName ? `Branch: ${input.branchName}` : null,
      `Period: ${input.periodLabel}`,
      `Cohort: ${cohortLabel}`,
      `Tier: ${tierLabel}`,
      `Generated: ${generated}`,
      `Customers: ${input.customers.length}`,
    ]
      .filter(Boolean)
      .join('   |   '),
    pageWidth / 2,
    y,
    { align: 'center' },
  );
  y += 7;

  // Summary strip: tiers + totals
  const { summary } = input;
  autoTable(doc, {
    startY: y,
    head: [[
      'VIP',
      'Core',
      'Pay/Asset Risk',
      'Low Priority',
      'New',
      'Total Out (Rs)',
      'Total In (Rs)',
      'Receivables (Rs)',
      'Del / Ret / Held',
    ]],
    body: [[
      String(summary.byTier.VIP || 0),
      String(summary.byTier.CORE || 0),
      String(summary.byTier.AT_RISK || 0),
      String(summary.byTier.LOW_PRIORITY || 0),
      String(summary.byTier.NEW || 0),
      formatRs(summary.totalOut),
      formatRs(summary.totalIn),
      formatRs(summary.totalReceivables),
      `${summary.totalDelivered} / ${summary.totalReturned} / ${summary.totalHoldings}`,
    ]],
    styles: { fontSize: 8, cellPadding: 2, halign: 'center' },
    headStyles: { fillColor: [67, 56, 202], textColor: 255, halign: 'center' },
    margin: { left: 12, right: 12 },
  });
  y = ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable?.finalY || y) + 4;

  doc.setFontSize(7.2);
  doc.setTextColor(100);
  doc.text(
    'Scores (0–100) are normalized separately inside B2B and B2C cohorts using cash collected, realized profit, all LPG cylinder capacities (kg), frequency, recency, B2B payment/return discipline & asset turnover, and B2C refill volume & active security retention.',
    pageWidth / 2,
    y,
    { align: 'center' },
  );
  doc.setTextColor(0);
  y += 5;

  const headRow = [
    '#',
    'Customer',
    'Type',
    'Tier',
    'Score',
    'Total Out',
    'Total In',
    'Receivables',
    'Delivered (kg)',
    'Returned',
    'Holdings',
    ...(input.canViewProfit ? ['Profit'] : []),
    'Key Signals',
  ];

  const rows = input.customers;
  const bodyRows = rows.map((c, idx) => [
    String(idx + 1),
    c.name,
    c.cohort,
    TIER_LABEL[c.tier],
    String(c.score),
    formatRs(c.totalOut),
    formatRs(c.totalIn),
    formatRs(c.receivables),
    `${c.cylindersDelivered} (${Math.round(c.totalKgDelivered)})`,
    String(c.cylindersReturned),
    c.cohort === 'B2B'
      ? c.holdings > 0 && c.cylinderTurnover !== null
        ? `${c.holdings} (${c.cylinderTurnover.toFixed(1)}x)`
        : c.holdings === 0 && c.cylindersDelivered > 0
          ? '0 (All ret.)'
          : String(c.holdings)
      : c.holdings > 0
        ? c.securityHeldAmount > 0
          ? `${c.holdings} (Rs ${formatRs(c.securityHeldAmount)})`
          : String(c.holdings)
        : c.securityReturnedCount > 0
          ? '0 (Exited)'
          : c.cylindersDelivered > 0
            ? '0 (Own cyl)'
            : '0',
    ...(input.canViewProfit ? [formatRs(c.realizedProfit ?? 0)] : []),
    c.signals.join(' · ') || '—',
  ]);

  const totalOut = rows.reduce((s, c) => s + c.totalOut, 0);
  const totalIn = rows.reduce((s, c) => s + c.totalIn, 0);
  const totalRec = rows.reduce((s, c) => s + c.receivables, 0);
  const totalDel = rows.reduce((s, c) => s + c.cylindersDelivered, 0);
  const totalKg = rows.reduce((s, c) => s + c.totalKgDelivered, 0);
  const totalRet = rows.reduce((s, c) => s + c.cylindersReturned, 0);
  const totalHeld = rows.reduce((s, c) => s + c.holdings, 0);
  const totalProfit = rows.reduce((s, c) => s + (c.realizedProfit ?? 0), 0);

  const footerRow = [
    '',
    'TOTAL',
    '',
    '',
    '',
    formatRs(totalOut),
    formatRs(totalIn),
    formatRs(totalRec),
    `${totalDel} (${Math.round(totalKg)})`,
    String(totalRet),
    String(totalHeld),
    ...(input.canViewProfit ? [formatRs(totalProfit)] : []),
    `${rows.length} customer(s)`,
  ];

  autoTable(doc, {
    startY: y,
    tableWidth: pageWidth - 24,
    head: [headRow],
    body: bodyRows.length > 0 ? bodyRows : [[
      {
        content: 'No customers match the selected filters.',
        colSpan: headRow.length,
        styles: { halign: 'center', textColor: [120, 120, 120] },
      },
    ]],
    foot: bodyRows.length > 0 ? [footerRow] : undefined,
    styles: { fontSize: 7.2, cellPadding: 1.8, valign: 'middle' },
    headStyles: { fillColor: [30, 64, 175], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },
      1: { cellWidth: input.canViewProfit ? 38 : 42 },
      2: { halign: 'center', cellWidth: 11 },
      3: { halign: 'center', cellWidth: 20 },
      4: { halign: 'center', cellWidth: 11 },
      5: { halign: 'right', cellWidth: 20 },
      6: { halign: 'right', cellWidth: 20 },
      7: { halign: 'right', cellWidth: 20 },
      8: { halign: 'right', cellWidth: 22 },
      9: { halign: 'right', cellWidth: 14 },
      10: { halign: 'right', cellWidth: 21 },
      ...(input.canViewProfit ? { 11: { halign: 'right', cellWidth: 19 } } : {}),
    },
    margin: { left: 12, right: 12, bottom: 14 },
    didDrawPage: (data) => {
      const pageCount = doc.getNumberOfPages();
      doc.setFontSize(7.5);
      doc.setTextColor(120);
      doc.text(
        `Page ${data.pageNumber} of ${pageCount}`,
        pageWidth - 12,
        pageHeight - 6,
        { align: 'right' },
      );
      doc.setTextColor(0);
    },
  });

  return doc.output('blob');
}

