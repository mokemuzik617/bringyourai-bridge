import { PM_BODY_CHARS, PM_TITLE_CHARS } from '../limits.js';
import { addDays, isoWeekday } from './planning.js';
import type { PmBrand, PmCarePlan, PmClientReport } from './types.js';

/**
 * S5 Comms and setup: what the Weekly report, Client inbox, Brand kit, Care plan and White label pages read, and the
 * small pure helpers the room server and the app share. No I/O here.
 */

/** pm_report_list. A client seat gets only the reports a person approved (`clientSeesReport`) and no recipients. */
export interface PmReportList {
  reports: PmClientReport[];
  /** This week's Monday in the room's time zone. */
  weekStart: string;
  /** The Lead AI's name, or null when the room has none (the host writes the draft). */
  lead: string | null;
  /** Whether this server can email a report (outgoing mail set up). Without it, Send posts to the client portal. */
  email: boolean;
  /** The addresses the last report went to. */
  recipients: string[];
}
/** A client reads a report once a person approved it. Drafts never reach them. */
export const clientSeesReport = (r: Pick<PmClientReport, 'status'>): boolean => r.status === 'approved' || r.status === 'sent';

/** Monday of the week `day` falls in. */
export const weekStartOf = (day: string): string => addDays(day, 1 - (isoWeekday(day) || 1));

/** The next day a care plan runs: this month's `dayOfMonth` if it is still ahead (or today), else next month's. `after` skips today. */
export function nextCareRunDay(today: string, dayOfMonth: number, after = false): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d < dayOfMonth || (d === dayOfMonth && !after)) return `${y}-${pad(m)}-${pad(dayOfMonth)}`;
  return m === 12 ? `${y + 1}-01-${pad(dayOfMonth)}` : `${y}-${pad(m + 1)}-${pad(dayOfMonth)}`;
}
export type PmCarePlanRow = PmCarePlan & { lastRunDay: string | null };


export const BRAND_FILE = 'brand.md';
/** The brand kit as the AI folder's brand.md, which every AI reads first. */
export function brandMarkdown(b: PmBrand): string {
  const parts = [`# Brand kit${b.name ? `: ${b.name}` : ''}`, '', 'Use this for every page, email and report made for this client.'];
  if (b.voice) parts.push('', '## Voice', b.voice);
  if (b.colors?.length) parts.push('', '## Colors', ...b.colors.map(c => `- ${c}`));
  if (b.fonts?.length) parts.push('', '## Fonts', ...b.fonts.map(f => `- ${f}`));
  if (b.logoFileId) parts.push('', '## Logo', `Library file ${b.logoFileId}`);
  if (b.notes) parts.push('', '## Notes', b.notes);
  return `${parts.join('\n')}\n`;
}

/**
 * pm_intake_settings. The form token is shown once, right after it is made (only a hash is kept); the page builds the
 * link with intakeFormUrl (agency.ts), since the room's address is the page's own.
 */
export interface PmIntakeSettings {
  form: { on: boolean; hint: string | null; madeAt: number | null; token: string | null };
  /** Forwarding email (inbound domain set up): `available` false shows "Available once set up". */
  email: { available: boolean; on: boolean; domain: string | null; key: string | null };
  /** Items that came in by form or email in the last 30 days. */
  recent: number;
}
export interface IntakeFields { name: string; email: string; subject: string; message: string; spam: boolean }
/** Cut to n characters, never through a word: a cut part of a key or a link password is a part nobody can mask. */
export const cutWhole = (s: string, n: number): string => s.length <= n ? s : /\S/.test(s[n]!) ? s.slice(0, n).replace(/\S+$/, '').trimEnd() : s.slice(0, n);
const field = (v: unknown, n: number) => typeof v === 'string' ? cutWhole(v.replace(/\r\n?/g, '\n').trim(), n) : '';
/** A one-line field (name, email, subject): every run of whitespace, line breaks included, is one space. */
const lineField = (v: unknown, n: number) => typeof v === 'string' ? cutWhole(v.replace(/\s+/g, ' ').trim(), n) : '';
/**
 * A website form post (form-encoded or JSON). `website` is the hidden honeypot: a person never fills it, a bot does.
 * Null for a post without a message or one that does not parse.
 */
export function parseIntakeForm(body: string, contentType: string): IntakeFields | null {
  let raw: Record<string, unknown>;
  if (/json/i.test(contentType)) {
    try { const v = JSON.parse(body) as unknown; if (!v || typeof v !== 'object' || Array.isArray(v)) return null; raw = v as Record<string, unknown>; }
    catch { return null; }
  } else raw = Object.fromEntries(new URLSearchParams(body));
  const message = field(raw.message ?? raw.text ?? raw.body, PM_BODY_CHARS);
  if (!message) return null;
  return { name: lineField(raw.name, 120), email: lineField(raw.email, 200), subject: lineField(raw.subject, PM_TITLE_CHARS), message, spam: field(raw.website, 500) !== '' };
}
/** A form or email message as a Triage item: its first line (or subject) is the title, the words are kept as written. */
export function intakeTriage(f: IntakeFields, source: 'form' | 'email'): { title: string; body: string; reporterLabel: string | null } {
  const first = f.subject || f.message.split('\n').find(l => l.trim())?.trim() || 'Message from the website';
  const title = first.length > PM_TITLE_CHARS ? `${first.slice(0, PM_TITLE_CHARS - 1).trimEnd()}…` : first;
  const who = f.name && f.email ? `${f.name} <${f.email}>` : f.name || f.email || null;
  const from = source === 'form' ? 'Sent through the website form' : 'Sent by email';
  // The sender's name and address stay out of the body (it is saved and copied into a task).
  return { title, body: `${f.message}\n\n${from}.`.slice(0, PM_BODY_CHARS), reporterLabel: who };
}

/** White label (team-wide): applied to the client portal, the public link, reports and invoices. */
export interface PmWhiteLabel {
  name: string | null;
  /** An https image URL. */
  logoUrl: string | null;
  /** The logo itself, fetched once when saved, as a data: URL: the app and the share page load no outside images. */
  logoData?: string | null;
  color: string | null;
  domain: string | null;
  /** Custom domains need custom domains switched on for this server; false shows "Available once set up". */
  domainAvailable: boolean;
}
export const EMPTY_WHITE_LABEL: PmWhiteLabel = Object.freeze({ name: null, logoUrl: null, color: null, domain: null, domainAvailable: false }) as PmWhiteLabel;
/** GET /api/team/white-label: the label, and whether the team's plan lacks Agency (the tab shows the lock). */
export interface PmWhiteLabelState { label: PmWhiteLabel; locked: boolean }
