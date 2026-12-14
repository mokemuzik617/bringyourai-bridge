/**
 * Developer tools: localization workbench (Team). Types, limits and its commands; the runtime helpers are in l10n-kit.ts (spread into PM_COMMANDS
 * by devtools/index.ts).
 *
 * Files are read in the browser (decode, parse, split into batches) and only entries reach the server, so the server
 * never parses a team's file. Each import also sends the file's layout (JSON nested or flat, indent, line endings, CSV
 * delimiter and columns, the PO header); the server keeps it with the key order so an export of an unchanged file comes
 * out byte for byte the same. v1 reads JSON, CSV and gettext PO (no Apple .strings or Android XML).
 */
import { z } from 'zod';
import { id, name, note, reqId } from './common.js';

export const DT_MAX_L10N_KEYS = 5_000;
/** Strings kept in all, obsolete ones included (obsolete strings are never deleted). */
export const DT_MAX_L10N_KEYS_KEPT = 10_000;
export const DT_MAX_L10N_LOCALES = 30;
export const DT_L10N_TEXT_CHARS = 4_000;
export const DT_L10N_KEY_CHARS = 500;
/** Entries per import batch; the browser also keeps each batch under DT_L10N_BATCH_BYTES (a room frame is 64 KB). */
export const DT_L10N_IMPORT_BATCH = 2_000;
export const DT_L10N_BATCH_BYTES = 40_000;
/** Files over this are refused in the browser before they are read. */
export const DT_L10N_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const DT_MAX_GLOSSARY = 300;
export const DT_MAX_L10N_RELEASES = 100;
export const DT_L10N_PAGE = 200;

// ---------- Types ----------
export const DT_PLURAL_CATS = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
export type DtPluralCat = (typeof DT_PLURAL_CATS)[number];
export type DtForms = Partial<Record<DtPluralCat, string>>;
/** missing: no wording (or a plural without all its forms); sent_back: a reviewer asked for a change. */
export type DtL10nStatus = 'missing' | 'needs_review' | 'sent_back' | 'approved';
export type DtL10nFilter = 'all' | 'missing' | 'review' | 'changed' | 'approved' | 'obsolete';
export interface DtL10nString {
  key: string;
  /** The source wording (a plural's `one` form, or `other`), and every form when the string is plural. */
  source: string; sourceForms: DtForms | null;
  context: string | null; obsolete: boolean; updatedAt: number;
  /** The locale asked for. `changed`: the source moved since this wording was approved. */
  text: string | null; forms: DtForms | null; status: DtL10nStatus; changed: boolean;
  by: string | null; at: number | null;
  /** The approved wording still used by exports, when a newer edit or suggestion waits for review. */
  approvedText: string | null;
  /** The reviewer's note when they sent it back. */
  note: string | null;
  /** Plural forms the locale needs that this wording lacks. */
  missingForms: DtPluralCat[];
  /** Placeholder and glossary warnings (never blocks). */
  warnings: string[];
}
export interface DtL10nLocale {
  locale: string; name: string; reviewerId: string | null;
  total: number; approved: number; review: number; sentBack: number; missing: number; changed: number;
}
export interface DtGlossaryTerm { id: number; term: string; locale: string | null; translation: string | null; keep: boolean; note: string | null }
export type DtL10nAction = 'imported' | 'edited' | 'suggested' | 'approved' | 'sent_back' | 'source_changed' | 'minor_edit' | 'obsolete' | 'restored';
export interface DtL10nHistory { id: number; key: string; locale: string; action: DtL10nAction; text: string | null; forms: DtForms | null; note: string | null; by: string | null; at: number }
export interface DtL10nRelease { id: number; name: string; at: number; byId: string; counts: { locale: string; approved: number; total: number }[] }
export interface DtL10nView {
  sourceLocale: string | null; sourceTotal: number; obsoleteTotal: number;
  locales: DtL10nLocale[]; locale: string | null;
  /** The plural forms the selected locale uses (Intl.PluralRules). */
  pluralCats: DtPluralCat[];
  strings: DtL10nString[]; matched: number; offset: number;
  glossary: DtGlossaryTerm[]; releases: DtL10nRelease[];
  /** Formats with a remembered layout for the selected locale (or the source). */
  layouts: DtL10nFormat[];
  canEdit: boolean; canReview: boolean; canManage: boolean;
}

export const DT_L10N_FORMATS = ['json', 'csv', 'po'] as const;
export type DtL10nFormat = (typeof DT_L10N_FORMATS)[number];
export interface DtL10nEntry {
  key: string; text: string; forms?: DtForms | null; context?: string | null;
  /** PO `#, fuzzy`: stays for review even when the import approves. */
  fuzzy?: boolean;
  /** A nested JSON path that `key.split('.')` would not give back (a segment holds a dot). */
  path?: string[];
}
/** How a file was written, kept per locale and format so the export writes it the same way. */
export interface DtL10nLayout {
  bom?: boolean;
  json?: { nested: boolean; indent: string; eol: '\n' | '\r\n'; finalNewline: boolean };
  /** roles: 'key', 'context', 'skip', or a locale for each column. */
  csv?: { delimiter: ',' | ';' | '\t'; eol: '\n' | '\r\n'; finalNewline: boolean; quoteAll: boolean; header: string[] | null; roles: string[] };
  po?: { header: string; pot: boolean };
  /** Filled by the server: the file's keys in order, and the JSON paths that differ from key.split('.'). */
  order?: string[]; paths?: Record<string, string[]>;
}

// ---------- Locales and plurals ----------
export const dtLocaleOk = (v: string): boolean => /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8}){0,2}$/.test(v);
export type DtL10nEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
export interface DtCsvColumn { index: number; header: string; role: string }
// ---------- Writing files ----------
export interface DtL10nOutRow { key: string; source: string; sourceForms: DtForms | null; context: string | null }
export interface DtL10nOutValue { text: string; forms: DtForms | null; fuzzy?: boolean }
export interface DtL10nWriteInput {
  /** Rows in the order to write. */
  rows: DtL10nOutRow[];
  locale: string; sourceLocale: string;
  /** Wording per locale (the source included when exporting it); a row with no value is left out. */
  values: Record<string, Map<string, DtL10nOutValue>>;
  layout: DtL10nLayout | null;
}

// ---------- Commands ----------
export const DT_L10N_COMMANDS = /* @__PURE__ */ (() => {
  // Built inside so a bundle that leaves the commands out leaves these schemas out too.
  const locale = z.string().trim().refine(dtLocaleOk, 'a locale like fr or pt-BR');
  const key = z.string().min(1).max(DT_L10N_KEY_CHARS);
  const formsSchema = z.object(Object.fromEntries(DT_PLURAL_CATS.map(c => [c, z.string().max(DT_L10N_TEXT_CHARS).optional()])) as Record<DtPluralCat, z.ZodOptional<z.ZodString>>)
    .strict().refine(f => Object.values(f).reduce((n, v) => n + (v?.length ?? 0), 0) <= DT_L10N_TEXT_CHARS, 'plural forms are too long together');
  const eol = z.enum(['\n', '\r\n']);
  const layoutSchema = z.object({
    bom: z.boolean().optional(),
    json: z.object({ nested: z.boolean(), indent: z.string().max(8).regex(/^[ \t]*$/), eol, finalNewline: z.boolean() }).strict().optional(),
    csv: z.object({ delimiter: z.enum([',', ';', '\t']), eol, finalNewline: z.boolean(), quoteAll: z.boolean(),
      header: z.array(z.string().max(200)).max(64).nullable(), roles: z.array(z.string().max(40)).max(64) }).strict().optional(),
    po: z.object({ header: z.string().max(4000), pot: z.boolean() }).strict().optional(),
  }).strict();
  const entrySchema = z.object({
    key, text: z.string().max(DT_L10N_TEXT_CHARS), forms: formsSchema.nullable().optional(), context: z.string().max(500).nullable().optional(),
    fuzzy: z.boolean().optional(), path: z.array(z.string().max(200)).min(1).max(20).optional(),
  }).strict();
  return [
    // Localization (Team).
    z.object({ type: z.literal('pm_l10n_view'), reqId, locale: locale.optional(), filter: z.enum(['all', 'missing', 'review', 'changed', 'approved', 'obsolete']).optional(),
      q: z.string().max(200).optional(), offset: z.number().int().min(0).max(DT_MAX_L10N_KEYS_KEPT).optional() }),
    /**
     * One batch of a file the browser read. Batches of one import share `importId` and come in order (`part` 0, 1, ...);
     * the last says `done`. `layout` rides on part 0. `minorEdit` (source only) keeps approved wording approved;
     * `partial` (source only) does not mark absent keys obsolete; `approve` (the locale's reviewer) approves non-fuzzy wording.
     */
    z.object({ type: z.literal('pm_l10n_import'), reqId, importId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), part: z.number().int().min(0).max(1000), done: z.boolean(),
      locale, source: z.boolean(), format: z.enum(DT_L10N_FORMATS), minorEdit: z.boolean().optional(), partial: z.boolean().optional(), approve: z.boolean().optional(),
      fileName: z.string().max(200).optional(), layout: layoutSchema.optional(), entries: z.array(entrySchema).max(DT_L10N_IMPORT_BATCH) }),
    z.object({ type: z.literal('pm_l10n_locale_save'), reqId, locale, reviewerId: z.string().min(1).max(100).nullable() }),
    z.object({ type: z.literal('pm_l10n_locale_delete'), reqId, locale }),
    /** A person edits a wording, or an AI suggests one: it waits for the locale's reviewer (a reviewer may `approve` at once). */
    z.object({ type: z.literal('pm_l10n_set'), reqId, key, locale, text: z.string().max(DT_L10N_TEXT_CHARS).optional(), forms: formsSchema.optional(), approve: z.boolean().optional() }),
    /** People only: approve wording, or send it back with a note. */
    z.object({ type: z.literal('pm_l10n_review'), reqId, locale, keys: z.array(key).min(1).max(500), approve: z.boolean(), note: note.optional() }),
    z.object({ type: z.literal('pm_l10n_glossary_save'), reqId, id: id.optional(), term: z.string().trim().min(1).max(100), locale: locale.nullable(),
      translation: z.string().trim().max(200).nullable(), keep: z.boolean(), note: note.nullable().optional() }),
    z.object({ type: z.literal('pm_l10n_glossary_delete'), reqId, id }),
    z.object({ type: z.literal('pm_l10n_history'), reqId, key, locale: locale.optional() }),
    z.object({ type: z.literal('pm_l10n_release'), reqId, name }),
    z.object({ type: z.literal('pm_l10n_release_delete'), reqId, id }),
    /** Free: a locale's approved wording (every wording with `all`), now or as of a release, in the team's format. */
    z.object({ type: z.literal('pm_l10n_export'), reqId, locale, format: z.enum(DT_L10N_FORMATS), releaseId: id.optional(), all: z.boolean().optional() }),
  ] as const;
})();
