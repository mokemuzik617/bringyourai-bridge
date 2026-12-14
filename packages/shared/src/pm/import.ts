import type { PmPriority } from './types.js';

/**
 * Importers: bring existing work into a project's Triage (or straight into the Backlog) from a file people already
 * have. The readers (importers.ts, '@bringyourai/shared/importers', kept out of the package index so no startup
 * bundle carries them) are pure and run in the browser, so a file never leaves the person's computer except as the
 * items they chose to import. The room server checks each item again (protocol.ts pm_import) and files it.
 *
 *   CSV       any spreadsheet export with a title-like column (Title, Name, Summary, Task, Card name, Subject ...)
 *   GitHub    `gh issue list --json ...` output or the REST issues JSON (pull requests are skipped)
 *   Trello    a board's JSON export (Menu > Print, export and share > Export as JSON)
 *   Jira      the CSV export (Issue key + Summary columns) or the REST search JSON ({ issues: [...] })
 *
 * Finished work (closed, done, archived) is counted and left out: Triage is for work still to do.
 */

export const PM_IMPORT_FORMATS = ['csv', 'github', 'trello', 'jira'] as const;
export type PmImportFormat = (typeof PM_IMPORT_FORMATS)[number];
export const PM_IMPORT_FORMAT_NAMES: Readonly<Record<PmImportFormat, string>> = { csv: 'CSV', github: 'GitHub issues', trello: 'Trello', jira: 'Jira' };
/** Items one import command may carry (the web sends a long file in parts, each under the room's frame size). */
export const PM_IMPORT_BATCH = 50;
/** Items one file may hold; more is refused before anything is sent. */
export const PM_IMPORT_MAX_ITEMS = 1_000;
/** An imported item's details are clipped to this, with its link kept, so a batch stays small. */
export const PM_IMPORT_BODY_CHARS = 2_000;
/** The biggest file read, so a wrong file (a video, a database dump) fails fast and plainly. */
export const PM_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
/** Where an imported item came from, on the Triage item (source_ref): `import:<format>:<ref>`; a re-import skips it. */
export const PM_IMPORT_REF_PREFIX = 'import:';
export const PM_IMPORT_REF_CHARS = 200;

export interface PmImportItem {
  /** Unique within the file's source, e.g. `owner/repo#12`, `ABC-12`, a Trello card id, or a CSV row's own id. */
  ref: string;
  title: string;
  body: string;
  priority: PmPriority | null;
  labels: string[];
  url: string | null;
}
export interface PmImportParse {
  format: PmImportFormat;
  /** Open work, in file order. */
  items: PmImportItem[];
  /** Finished items left out (closed, done, archived). */
  finished: number;
  /** Rows with no title, left out. */
  untitled: number;
  /** Pull requests in a GitHub file, left out (they are not tasks). */
  pullRequests: number;
  /** CSV only: the column used for each field, for the preview ("Title from Summary"). */
  columns?: { title: string; body?: string; priority?: string; status?: string; labels?: string[] };
}
// Never cut through a word: a cut part of a key or a link password is a part nobody can mask.
const clip = (s: string, n: number) => s.length > n ? `${(/\S/.test(s[n - 1]!) ? s.slice(0, n - 1).replace(/\S+$/, '') : s.slice(0, n - 1)).trimEnd()}…` : s;

/** The details an imported item carries: its own text (clipped) and where it came from. */
export function importBody(format: PmImportFormat, it: Pick<PmImportItem, 'ref' | 'body' | 'url'>): string {
  const where = `Imported from ${PM_IMPORT_FORMAT_NAMES[format]}${it.ref && !/^row \d+$/.test(it.ref) ? ` (${it.ref})` : ''}${it.url ? `: ${it.url}` : '.'}`;
  return `${it.body ? `${clip(it.body, PM_IMPORT_BODY_CHARS)}\n\n` : ''}${where}`;
}
