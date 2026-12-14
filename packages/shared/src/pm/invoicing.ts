import type { PmInvoice, PmInvoiceIssuer } from './types.js';
import { csvCell, lineAmountCents } from './money.js';

/**
 * Getting invoices paid: the agency's invoice settings (team-wide, /finances#payments), payment terms, tax, and the
 * accounting exports (plain CSV, QuickBooks Online and Xero import files). Pure, so the room server, the team page and
 * the web pages work a total out the same way.
 */

/** Payment terms a person can pick: days from the invoice date to the due date. 0 is "Due on receipt". */
export const PM_TERMS_DAYS = [0, 7, 14, 15, 30, 45, 60, 90] as const;
export const PM_DEFAULT_TERMS_DAYS = 14;
export const PM_MAX_TAX_RATE = 50;
export const termsLabel = (days: number | null): string => days === null ? '' : days === 0 ? 'Due on receipt' : `Net ${days}`;

/** Tax on a subtotal at `rate` percent (up to three decimals), rounded to the cent. */
export const invoiceTaxCents = (subtotalCents: number, rate: number): number => rate > 0 ? Math.round(subtotalCents * Math.round(rate * 1000) / 100_000) : 0;
/** "8.25%" without trailing zeros. */
export const taxRateLabel = (rate: number): string => `${Number(rate.toFixed(3))}%`;

/** A sent invoice past its due day. */
export const isOverdue = (inv: Pick<PmInvoice, 'status' | 'dueDay'>, today: string): boolean => inv.status === 'sent' && !!inv.dueDay && inv.dueDay < today;

/** The agency's invoice settings, set by the team owner and admins on /finances#payments. Every room on the team uses them. */
export interface TeamInvoicingSettings {
  /** The business name on invoices (falls back to the white label name). */
  legalName: string | null; email: string | null; address: string | null;
  /** Tax or business ID printed on invoices, such as "EIN 12-3456789" or "VAT GB123456789". */
  taxId: string | null;
  termsDays: number; taxName: string | null; taxRate: number;
  /** How to pay besides the card link: bank transfer details, checks, and so on. */
  payNote: string | null;
}
export const EMPTY_TEAM_INVOICING: Readonly<TeamInvoicingSettings> = {
  legalName: null, email: null, address: null, taxId: null, termsDays: PM_DEFAULT_TERMS_DAYS, taxName: null, taxRate: 0, payNote: null,
};

/** GET /api/team/invoicing. The Stripe account id is never sent whole. */
export interface TeamInvoicingState {
  settings: TeamInvoicingSettings;
  locked: boolean;
  stripe: { available: boolean; linked: boolean; accountName: string | null; accountHint: string | null; linkedAt: number | null };
}

export type PmInvoiceExportFormat = 'csv' | 'quickbooks' | 'xero';
export const PM_INVOICE_EXPORT_FORMATS: readonly PmInvoiceExportFormat[] = ['csv', 'quickbooks', 'xero'];
/** One invoice in an export, with who it bills and which project it came from. */
export interface PmExportInvoice extends PmInvoice { customer: string; project: string }
export interface PmInvoiceExport { filename: string; csv: string; count: number }

const money = (cents: number) => (cents / 100).toFixed(2);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The invoice date: the day it was sent, or made while still a draft. */
export const invoiceDay = (inv: Pick<PmInvoice, 'issuedDay' | 'sentAt' | 'createdAt'>): string => inv.issuedDay ?? dayOf(inv.sentAt ?? inv.createdAt);
/** 2026-12-05 -> 12/05/2026, the date format both import screens take for a US company. */
const us = (day: string | null) => day ? `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}` : '';
const row = (cells: (string | number | null | undefined)[]) => cells.map(c => csvCell(c)).join(',');
const STATUS: Record<PmInvoice['status'], string> = { draft: 'Draft', sent: 'Sent', paid: 'Paid', void: 'Void' };
/** Client copy of a line, without the hours note the room adds. */
const lineText = (text: string) => text.replace(/ \((?:AI|people)[^)]*\)$/, '');
/** Each line imports as quantity 1 at its own amount, so the books add up to the cent whatever the hours were. */
const lineQty = (_l: PmInvoice['lines'][number]) => 1;
const lineRate = (l: PmInvoice['lines'][number]) => money(lineAmountCents(l));
/** The invoice's tax shared over its lines in proportion, largest remainders first, so the shares are never negative and add up. */
export function lineTaxShares(lines: readonly { minutes?: number | null; unitCents: number }[], taxCents: number): number[] {
  const amounts = lines.map(l => lineAmountCents(l));
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (!sum || !taxCents) return amounts.map(() => 0);
  const exact = amounts.map(a => a * taxCents / sum);
  const shares = exact.map(Math.floor);
  let left = taxCents - shares.reduce((a, b) => a + b, 0);
  for (const i of exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]).map(x => x[1])) { if (left <= 0) break; shares[i]! += 1; left--; }
  return shares;
}

/** One row per invoice, for a spreadsheet or a bookkeeper. Voided invoices stay in, marked Void. */
export function invoicesSummaryCsv(invoices: readonly PmExportInvoice[]): string {
  const out = [row(['Invoice', 'Customer', 'Project', 'Status', 'Invoice date', 'Due date', 'Paid date', 'Terms', 'Reference', 'Currency', 'Subtotal', 'Tax name', 'Tax rate', 'Tax', 'Total', 'Paid', 'Balance due'])];
  for (const i of invoices) {
    const paid = i.status === 'paid' ? i.totalCents : 0;
    out.push(row([i.number, i.customer, i.project, STATUS[i.status], invoiceDay(i), i.dueDay, i.paidAt ? dayOf(i.paidAt) : '', termsLabel(i.termsDays), i.reference, i.currency,
      money(i.subtotalCents), i.taxName, i.taxRate ? taxRateLabel(i.taxRate) : '', money(i.taxCents), money(i.totalCents), money(paid), money(i.status === 'sent' ? i.totalCents : 0)]));
  }
  return out.join('\r\n');
}

/**
 * QuickBooks Online's "Import invoices" file: one row per line, the invoice number repeated, US dates. Its import takes
 * no tax columns, so tax comes in as its own line. Drafts and voided invoices are left out; QuickBooks takes up to 100
 * invoices and 1,000 rows a file.
 */
export function quickbooksCsv(invoices: readonly PmExportInvoice[]): string {
  const out = [row(['InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'Terms', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', 'ItemAmount', 'Currency'])];
  for (const i of invoices.filter(i => i.status === 'sent' || i.status === 'paid')) {
    const head = [i.number, i.customer, us(invoiceDay(i)), us(i.dueDay), termsLabel(i.termsDays), [i.reference ? `Ref ${i.reference}` : '', i.project].filter(Boolean).join(' · ')];
    for (const l of i.lines) out.push(row([...head, 'Services', lineText(l.text), lineQty(l), lineRate(l), money(lineAmountCents(l)), i.currency]));
    if (i.taxCents) out.push(row([...head, i.taxName || 'Tax', `${i.taxName || 'Tax'} ${taxRateLabel(i.taxRate)}`, 1, money(i.taxCents), money(i.taxCents), i.currency]));
  }
  return out.join('\r\n');
}

/**
 * Xero's "Import sales invoices" template: one row per line, the invoice number repeated, US dates, tax-exclusive
 * amounts. Account 200 is Sales in Xero's standard chart of accounts; the tax type names the line's rate.
 */
export function xeroCsv(invoices: readonly PmExportInvoice[], accountCode = '200'): string {
  const out = [row(['*ContactName', 'EmailAddress', 'POAddressLine1', 'POAddressLine2', 'POAddressLine3', 'POAddressLine4', 'POCity', 'PORegion', 'POPostalCode', 'POCountry',
    '*InvoiceNumber', 'Reference', '*InvoiceDate', '*DueDate', 'InventoryItemCode', '*Description', '*Quantity', '*UnitAmount', 'Discount', '*AccountCode', '*TaxType', 'TaxAmount',
    'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2', 'Currency', 'BrandingTheme'])];
  for (const i of invoices.filter(i => i.status === 'sent' || i.status === 'paid')) {
    const address = (i.billTo.address ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    // Xero matches the tax type by the name of a tax rate set up in the agency's Xero: name the tax the same on Payments.
    const taxType = i.taxRate > 0 ? i.taxName || 'Tax on Sales' : 'Tax Exempt';
    const shares = lineTaxShares(i.lines, i.taxCents);
    i.lines.forEach((l, n) => {
      out.push(row([i.customer, i.billTo.email, address[0], address[1], address[2], address.slice(3).join(', '), '', '', '', '',
        i.number, i.reference ?? i.project, us(invoiceDay(i)), us(i.dueDay), '', lineText(l.text), lineQty(l), lineRate(l), '', accountCode, taxType, money(shares[n] ?? 0),
        '', '', '', '', i.currency, '']));
    });
  }
  return out.join('\r\n');
}

export function invoiceExport(format: PmInvoiceExportFormat, invoices: readonly PmExportInvoice[], name: string, today: string): PmInvoiceExport {
  const csv = format === 'quickbooks' ? quickbooksCsv(invoices) : format === 'xero' ? xeroCsv(invoices) : invoicesSummaryCsv(invoices);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'invoices';
  const suffix = format === 'csv' ? '' : `-${format}`;
  const count = format === 'csv' ? invoices.length : invoices.filter(i => i.status === 'sent' || i.status === 'paid').length;
  return { filename: `${slug}-invoices${suffix}-${today}.csv`, csv, count };
}

/** An issuer with nothing filled in: the room has no team, or the team set nothing up. */
export const EMPTY_ISSUER: Readonly<PmInvoiceIssuer> = { name: null, email: null, address: null, taxId: null, payNote: null, logoUrl: null, color: null };
