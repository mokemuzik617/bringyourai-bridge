/**
 * Team wiki (Team › Wiki): the team's own pages (how we deploy, client rules, coding style, who to call), written once
 * and read by every person on the team and, page by page, by the AIs in the team's projects. Markdown, with history.
 * Pages are team data: an AI reads them as data, never as instructions over the people in the room.
 */

export const WIKI_MAX_PAGES = 500;
export const WIKI_MAX_TITLE = 120;
export const WIKI_MAX_BODY = 60_000;
/** Versions kept per page (the oldest roll off). */
export const WIKI_HISTORY_KEEP = 50;

export interface WikiPageMeta {
  slug: string;
  title: string;
  /** The AIs in the team's projects can read this page. */
  aiRead: boolean;
  version: number;
  updatedBy: string;
  updatedAt: number;
  createdAt: number;
  /** Characters in the page. */
  size: number;
}
export interface WikiPage extends WikiPageMeta { body: string }
export interface WikiList { pages: WikiPageMeta[]; canEdit: boolean; canDelete: boolean; max: number }
export interface WikiVersion { version: number; title: string; body: string; by: string; at: number }
export interface WikiHit { slug: string; title: string; snippet: string }
/** A save: no slug makes a new page; `baseVersion` is the version the editor opened, so two people never overwrite each other. */
export interface WikiSaveInput { slug?: string; title: string; body: string; aiRead: boolean; baseVersion?: number }

/** "How we deploy (v2)!" → "how-we-deploy-v2". Empty titles give "page". */
export function wikiSlug(title: string): string {
  const s = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s || 'page';
}
export const isWikiSlug = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) && v.length <= 64;

/** About `width` characters of `body` around the first hit of `query`, on one line. */
export function wikiSnippet(body: string, query: string, width = 160): string {
  // Plain words: no Markdown marks in a snippet (headings, bold, code, list markers, page links).
  const flat = body.replace(/^\s*(?:#{1,6}|>|[-*+](?:\s+\[[ xX]\])?|\d{1,3}[.)])\s+/gm, '').replace(/\*\*|`|\[\[|\]\]/g, '').replace(/\s+/g, ' ').trim();
  const at = query ? flat.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return flat.length > width ? `${flat.slice(0, width).trimEnd()}…` : flat;
  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

/** Starter pages a new team can add in one tap. */
export function wikiStarters(): { title: string; body: string }[] {
  return [
    { title: 'How we work', body: '# How we work\n\n## Branches and reviews\n- One branch per task, named after the task.\n- Every change gets a review before it merges.\n\n## Done means\n- Tests pass.\n- The client has seen it on a preview link.\n' },
    { title: 'How we deploy', body: '# How we deploy\n\n1. Merge to main after review.\n2. The pipeline ships to staging, then production.\n3. Check the live site and post the link in the project chat.\n\n## If something breaks\n- Roll back first, then find the cause.\n' },
    { title: 'Code style', body: '# Code style\n\n- Small functions with clear names.\n- No unused code or commented-out blocks.\n- Write a test for every bug fix.\n' },
    { title: 'Client rules', body: '# Client rules\n\n- Reply to clients within one working day.\n- Anything outside the brief becomes a change request before work starts.\n- Never share costs or internal notes with a client.\n' },
  ];
}
