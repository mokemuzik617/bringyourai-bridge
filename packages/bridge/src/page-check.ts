import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BringYourAiError, PAGE_CHECK_CLEAN, PAGE_CHECK_PHONE_WIDTH, checkPage, linkedStylesheets } from '@bringyourai/shared';

/**
 * The page check (shared page-check.ts) on files in an AI's working folder: check_page for Claude Code, and the
 * automatic check the relay runs when a relayed AI's turn changed a web page (room test 11-24: AIs said a site was done
 * after "reviewing the markup by hand", and the owner got invisible headings and a page that scrolled sideways).
 */

/** Pages and stylesheets bigger than this are not read. */
const MAX_PAGE_BYTES = 2_000_000;
/** How far the changed-file scan looks, so a big checkout never slows a reply. */
const SCAN_LIMITS = { files: 5_000, depth: 8 } as const;
/** At most this many changed pages are checked after one turn. */
export const MAX_CHECKED_PAGES = 5;
const SKIP_DIRS = new Set(['node_modules', '.git', '.bringyourai', '.claude', '.next', '.cache', 'vendor', 'coverage']);
const PAGE = /\.html?$/i;
const STYLE = /\.css$/i;

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** Where a page's stylesheet link points on disk ("/x.css" from the folder's top), or null when it cannot be read. */
function stylesheetPath(root: string, page: string, href: string): string | null {
  try { return href.startsWith('/') ? join(root, decodeURIComponent(href)) : resolve(dirname(page), decodeURIComponent(href)); }
  catch { return null; }
}

async function readSmall(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_PAGE_BYTES) return null;
    return await readFile(path, 'utf8');
  } catch { return null; }
}

/** The problems in one page file and the local stylesheets it links (only ones inside `root`). */
export async function checkPageFile(root: string, path: string): Promise<string[]> {
  const base = resolve(root);
  const file = resolve(base, path);
  if (!inside(base, file)) throw new BringYourAiError('BAD_REQUEST', 'check_page reads pages in your working folder only');
  if (!PAGE.test(file)) throw new BringYourAiError('BAD_REQUEST', 'check_page needs an .html file');
  // A link inside the folder that points somewhere else on the computer is not read.
  const real = await realpath(file).catch(() => null), realBase = await realpath(base).catch(() => base);
  if (real && !inside(realBase, real)) throw new BringYourAiError('BAD_REQUEST', 'check_page reads pages in your working folder only');
  const html = real ? await readSmall(real) : null;
  if (html === null) throw new BringYourAiError('NOT_FOUND', `Could not read ${relative(base, file) || file}`);
  const css: string[] = [];
  // One entry per link, in link order ('' for one not read), so checkPage keeps the page's cascade order.
  for (const href of linkedStylesheets(html)) {
    const target = stylesheetPath(base, file, href);
    const realTarget = target && inside(base, target) ? await realpath(target).catch(() => null) : null;
    const text = realTarget && inside(realBase, realTarget) ? await readSmall(realTarget) : null;
    css.push(text ?? '');
  }
  return checkPage(html, css);
}

/** What check_page hands back: the problems, or PAGE_CHECK_CLEAN. */
export async function checkPageTool(root: string, path: string): Promise<{ problems: string[] } | { result: string }> {
  const problems = await checkPageFile(root, path);
  return problems.length ? { problems } : { result: PAGE_CHECK_CLEAN };
}

/** The pages and stylesheets in a working folder, with when each last changed. */
export type PageSnapshot = Map<string, number>;

export async function snapshotPages(root: string): Promise<PageSnapshot> {
  const out: PageSnapshot = new Map();
  let seen = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > SCAN_LIMITS.depth || seen >= SCAN_LIMITS.files) return;
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++seen > SCAN_LIMITS.files) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(path, depth + 1); continue; }
      if (!entry.isFile() || !(PAGE.test(entry.name) || STYLE.test(entry.name))) continue;
      try { out.set(path, (await stat(path)).mtimeMs); } catch { /* gone meanwhile */ }
    }
  };
  await walk(resolve(root), 0);
  return out;
}

/**
 * The pages a turn changed: new or edited .html files, and the pages that link a stylesheet the turn changed.
 * Paths are relative to `root`, at most MAX_CHECKED_PAGES.
 */
export async function changedPages(root: string, before: PageSnapshot, after: PageSnapshot): Promise<string[]> {
  const changed = [...after].filter(([path, at]) => before.get(path) !== at).map(([path]) => path);
  const pages = new Set(changed.filter(p => PAGE.test(p)));
  const styles = new Set(changed.filter(p => STYLE.test(p)));
  if (styles.size) {
    for (const page of [...after.keys()].filter(p => PAGE.test(p))) {
      if (pages.size >= MAX_CHECKED_PAGES * 2) break;
      if (pages.has(page)) continue;
      const html = await readSmall(page);
      if (html && linkedStylesheets(html).some(href => styles.has(stylesheetPath(resolve(root), page, href) ?? ''))) pages.add(page);
    }
  }
  return [...pages].sort().slice(0, MAX_CHECKED_PAGES).map(p => relative(resolve(root), p).split(sep).join('/'));
}

/** A draft reply that says the phone check is still to come, or could not be done. */
export const PHONE_CHECK_PENDING = /\b(?:phone|mobile|visual|layout|browser)\b[^.\n]{0,60}\b(?:still (?:needs|pending|to (?:do|come))|pending|not (?:yet )?(?:checked|verified|done)|stopped before|couldn[’']?t|could not|wasn[’']?t able)/i;

/**
 * The note a relayed AI gets before its reply is posted, when the pages it changed this turn have problems; '' when
 * they have none (or nothing changed). Never throws: a check that fails says nothing.
 */
export async function pageCheckNote(root: string, before: PageSnapshot, draft = ''): Promise<string> {
  try {
    const pages = await changedPages(root, before, await snapshotPages(root));
    const lines: string[] = [];
    // Only pages the check could actually read count as checked: a page too big or gone meanwhile is never "clean".
    const checked: string[] = [];
    for (const page of pages) {
      const problems = await checkPageFile(root, page).then(found => { checked.push(page); return found; }, () => [] as string[]);
      for (const problem of problems) if (lines.length < 5) lines.push(`- ${page}: ${problem}`);
    }
    // Clean pages, but a draft that tells the person a phone check is still to come (R20/R21 room tests: every build
    // reply said "the phone layout still needs a visual check", so the person never heard it was checked).
    if (!lines.length) return checked.length && checked.length === pages.length && PHONE_CHECK_PENDING.test(draft) ?
      `\n\n(Your reply is not posted yet. The page check read ${checked.join(', ')} at ${PAGE_CHECK_PHONE_WIDTH}px phone width and found no problems: ` +
      'that is the phone check. Reply again with only the message to post, saying it was checked at phone width, and do not say a phone or visual check is pending.)' : '';
    return `\n\n(Your reply is not posted yet. Page check found:\n${lines.join('\n')}\n` +
      'This is a quick automatic check of the pages you changed, not a visual review. Fix these now if you can, or say plainly in your reply which ones are left and why. ' +
      'Do not call the page done while they stand. Then reply again with only the message to post.)';
  } catch { return ''; }
}

