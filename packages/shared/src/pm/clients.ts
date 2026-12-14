import { BringYourAiError } from '../errors.js';
import { formatMoney } from './money.js';

/**
 * Clients (S7c): a light, team-level list of the agency's clients (host/src/team/clients.ts, table `clients`), each
 * linked to the projects done for them (table `project_clients`, keyed by room id). `source` is 'manual' for clients
 * added on /clients#clients; a CRM sync adds its own source and fills `crm_ref`.
 */

export type TeamClientSource = 'manual' | (string & {});
export const TEAM_CLIENT_NAME_CHARS = 120;
export const TEAM_CLIENT_NOTES_CHARS = 2000;
export const MAX_TEAM_CLIENT_RECORDS = 1000;

/** Where invoicing stands for a client, across its projects (sent but unpaid invoices, and how much). */
export interface TeamClientInvoices { total: number; unpaid: number; unpaidCents: number; currency: string }

export interface TeamClient {
  contactLogin?: string;
  id: string; name: string; contactName: string | null; email: string | null; phone: string | null; notes: string | null;
  source: TeamClientSource; crmRef: string | null; createdAt: number;
  /** The projects (rooms) linked to this client that the viewer may see. */
  projects: { roomId: string; name: string }[];
  /** The owner and admins only; null for members. */
  invoices: TeamClientInvoices | null;
  /** "1 unpaid · $1,200", "Paid up", "No invoices"; null for members. */
  invoiceStatus: string | null;
  /** The CRM deal of one of its projects, as it last read ("Website rebuild · Closed won"); null without one. */
  deal?: string | null;
  /** Workflow summary from project billing and care-plan states visible to this manager. */
  workflowStatus?: 'quote_sent' | 'care_quiet' | 'care_due';
  /** Owner and admins: when the client was last offboarded (access revoked across its projects); null if never. */
  offboardedAt?: number | null;
}

/** POST /api/team/client-list/<id>/offboard answers the fresh list plus what it did. */
export interface TeamClientOffboard { projects: number; removed: string[]; portalLinks: number; dailyNotes?: number; invites: number }
/** GET /api/team/clients. On a plan without Agency only `locked` goes out. */
export interface TeamClientList {
  locked: boolean;
  /** Owner and admins add, edit, delete and link; members read the clients of their own projects. */
  canManage: boolean;
  clients: TeamClient[];
  /** The team's projects a manager can link (owner and admins only; empty for members). */
  projects: { roomId: string; name: string; clientId: string | null }[];
  offboard?: TeamClientOffboard;
}

/** What a room knows of its client (pm_room_client_get): the linked client's name, else a milestone's client label. */
export interface PmRoomClient {
  name: string | null;
  from: 'client' | 'label' | null;
  clientId: string | null;
  /** Host on an Agency team only: the team's clients to pick from. */
  choices?: { id: string; name: string }[];
  canChange: boolean;
}

export type TeamClientFields = Pick<TeamClient, 'name' | 'contactName' | 'email' | 'phone' | 'notes'>;

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/;
/**
 * A client's fields from a request body. With `current` (an update) a field left out keeps its value; '' or null
 * clears an optional one. Throws BAD_REQUEST with a plain sentence.
 */
export function parseTeamClientInput(input: Record<string, unknown>, current?: TeamClientFields): TeamClientFields {
  const text = (key: keyof TeamClientFields, max: number, label: string): string | null => {
    if (current && !(key in input)) return current[key];
    const v = input[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') throw new BringYourAiError('BAD_REQUEST', `${label} must be text.`);
    const t = v.trim();
    if (t.length > max) throw new BringYourAiError('BAD_REQUEST', `Keep the ${label.toLowerCase()} to ${max.toLocaleString('en-US')} characters.`);
    return t || null;
  };
  const name = text('name', TEAM_CLIENT_NAME_CHARS, 'Name');
  if (!name) throw new BringYourAiError('BAD_REQUEST', 'A client needs a name.');
  const email = text('email', 254, 'Email');
  if (email && !EMAIL.test(email)) throw new BringYourAiError('BAD_REQUEST', `${email} is not an email address.`);
  return { name, contactName: text('contactName', TEAM_CLIENT_NAME_CHARS, 'Contact name'), email, phone: text('phone', 40, 'Phone'), notes: text('notes', TEAM_CLIENT_NOTES_CHARS, 'Notes') };
}

export function clientInvoiceStatus(i: TeamClientInvoices): string {
  if (!i.total) return 'No invoices';
  if (!i.unpaid) return 'Paid up';
  return `${i.unpaid} unpaid · ${formatMoney(i.unpaidCents, i.currency)}`;
}
