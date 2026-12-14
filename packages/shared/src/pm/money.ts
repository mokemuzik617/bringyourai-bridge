import type { PmInvoice, PmInvoiceLine, PmQuote, PmQuoteLine, PmRetainer, PmTimeEntry } from './types.js';

/**
 * Money (S4): time and AI cost, rates, retainers, quotes, invoices, cost watch and profit. The pure helpers here are
 * shared by the room server, the web pages and the AI relay, so a total is worked out the same way everywhere.
 */

/** The room's rates (settings `pm:rates`). Bill rate is what the client pays per hour; internal is what an hour costs you. */
export interface PmRates { currency: string; billCentsPerHour: number; internalCentsPerHour: number; aiMarkupPct: number }
export const DEFAULT_PM_RATES: PmRates = Object.freeze({ currency: 'USD', billCentsPerHour: 0, internalCentsPerHour: 0, aiMarkupPct: 0 }) as PmRates;

/** A line with minutes is priced by the hour (unitCents = hourly rate); without, unitCents is the amount. */
export function lineAmountCents(line: { minutes?: number | null; unitCents: number }): number {
  return line.minutes === null || line.minutes === undefined ? line.unitCents : Math.round(line.minutes * line.unitCents / 60);
}
export const invoiceTotalCents = (lines: readonly { minutes?: number | null; unitCents: number }[]): number => lines.reduce((sum, l) => sum + lineAmountCents(l), 0);
export const quoteTotalCents = (lines: readonly PmQuoteLine[]): number => lines.reduce((sum, l) => sum + Math.round(l.qty * l.unitCents), 0);

/** One CSV cell: quoted when it holds a comma, quote or new line; a leading = + - @ is defused so a spreadsheet never runs it. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const amount = (cents: number) => (cents / 100).toFixed(2);
/** Invoice lines as CSV (Task, Description, Hours, Rate, Amount) with a total row. */
export function invoiceCsv(lines: readonly PmInvoiceLine[], _currency: string): string {
  const rows = [['Task', 'Description', 'Hours', 'Rate', 'Amount'].join(',')];
  for (const l of lines) {
    const hourly = l.minutes !== null && l.minutes !== undefined;
    rows.push([l.taskId ? `#${l.taskId}` : '', csvCell(l.text), hourly ? String(Math.round(l.minutes! / 6) / 10) : '', hourly ? amount(l.unitCents) : '', amount(lineAmountCents(l))].join(','));
  }
  rows.push(['', 'Total', '', '', amount(invoiceTotalCents(lines))].join(','));
  return rows.join('\r\n');
}

const SYMBOL: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', CAD: 'CA$', AUD: 'A$', JPY: '¥', INR: '₹' };
/** "$1,250" for whole amounts, "$18.40" otherwise. */
export function formatMoney(cents: number, currency = 'USD'): string {
  const whole = cents % 100 === 0;
  const n = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
  return `${cents < 0 ? '-' : ''}${SYMBOL[currency] ?? `${currency} `}${n}`;
}
/** Minutes as hours with one decimal: "2.5 h". */
export const formatHours = (minutes: number): string => `${Math.round(minutes / 6) / 10} h`;

export const monthOfDay = (day: string): string => day.slice(0, 7);
export const monthStart = (month: string): string => `${month}-01`;
const shift = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
export const nextMonthStart = (month: string): string => monthStart(shift(month, 1));
export const prevMonth = (month: string): string => shift(month, -1);

export interface PmRetainerMeter { includedMin: number; carriedMin: number; usedMin: number; leftMin: number; pct: number }
/**
 * This month's meter: hours included, plus last month's unused hours when rollover is on (one month back, never more
 * than a month's worth). `prevUsedMin` null: the retainer had not started last month.
 */
export function retainerMeter(r: { hoursPerMonth: number; rollover: boolean; usedMin: number; prevUsedMin: number | null }): PmRetainerMeter {
  const includedMin = Math.round(r.hoursPerMonth * 60);
  const carriedMin = r.rollover && r.prevUsedMin !== null ? Math.max(0, includedMin - r.prevUsedMin) : 0;
  const total = includedMin + carriedMin;
  const leftMin = Math.max(0, total - r.usedMin);
  const pct = total > 0 ? Math.min(100, Math.round(r.usedMin / total * 100)) : r.usedMin > 0 ? 100 : 0;
  return { includedMin, carriedMin, usedMin: r.usedMin, leftMin, pct };
}

// What the money pages read.

/** One time entry with names for the page. */
export interface PmTimeRow extends PmTimeEntry { taskTitle: string | null; memberName: string }
export interface PmTimeTask { taskId: number | null; title: string; aiMin: number; humanMin: number; aiUsd: number; billableCents: number }
export interface PmTimeReport {
  entries: PmTimeRow[];
  byTask: PmTimeTask[];
  totals: { aiMin: number; humanMin: number; aiUsd: number; billableCents: number };
  /** Host and team admins: everyone's time, the rates and the money. Others: their own time only, no money. */
  manager: boolean;
  rates: PmRates | null;
  /** The viewer's running timer. */
  timer: { taskId: number | null; startedAt: number } | null;
  today: string;
}
export interface PmInvoiceLinesResult { lines: PmInvoiceLine[]; csv: string; totalCents: number; currency: string }

export interface PmRetainerView {
  retainer: PmRetainer | null;
  month: string;
  /** The first day of next month, when the meter resets. */
  resetsDay: string;
  meter: PmRetainerMeter | null;
  /** This month's work against it, biggest first. */
  recent: { taskId: number | null; title: string; minutes: number; day: string }[];
}

/** A client seat's Billing page: only what was sent to them. Never costs, internal time or profit. */
export interface PmBillingView {
  quotes: Pick<PmQuote, 'id' | 'title' | 'status' | 'totalCents' | 'validUntil' | 'acceptedAt' | 'lines'>[];
  invoices: (Pick<PmInvoice, 'id' | 'number' | 'status' | 'currency' | 'totalCents' | 'dueDay' | 'payUrl' | 'paidAt' | 'createdAt' | 'sentAt' | 'termsDays' | 'subtotalCents'
    | 'taxName' | 'taxRate' | 'taxCents' | 'reference' | 'notes' | 'billTo' | 'issuer' | 'issuedDay'> & { lines: { text: string; amountCents: number }[] })[];
  /** The agency's logo (a data: URL) for the invoice sheet, sent once rather than on every invoice. */
  logo?: string | null;
  retainer: { hoursPerMonth: number; usedHours: number; leftHours: number; pct: number; resetsDay: string } | null;
  currency: string;
}
export interface PmQuoteList { quotes: PmQuote[]; currency: string }
export interface PmInvoiceList { invoices: PmInvoice[]; currency: string; stripe: 'off' | 'not_linked' | 'on'; /** The server sends email: invoices go to the billing email, and reminders work. */ email?: boolean; /** The agency's logo for the invoice sheet. */ logo?: string | null }

export interface PmCostWatchRow { projectId: number | null; name: string; aiUsdToDate: number; hostingCents: number; hostingNote: string | null; hostingToDateCents: number; budgetCents: number | null }
export interface PmCostWatch {
  month: string;
  /** AI spend in this room this month (all AIs), from the cost meter. */
  aiUsdMonth: number;
  hostingCentsMonth: number;
  rows: PmCostWatchRow[];
}

export interface PmProfitRow {
  roomId: string; room: string; projectId: number | null; project: string;
  revenueCents: number; revenueFrom: 'invoices' | 'quotes' | 'none';
  aiCents: number; peopleCents: number; hostingCents: number; profitCents: number;
  /** Profit over revenue, or null with no revenue. */
  marginPct: number | null;
}
export interface PmProfitReport {
  /** The team's plan does not include profit (Agency); nothing else is sent. */
  locked: boolean;
  rows: PmProfitRow[];
  totals: { revenueCents: number; costCents: number; profitCents: number; marginPct: number | null };
  rooms: number;
}
