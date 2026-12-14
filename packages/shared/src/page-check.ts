/**
 * A quick page check every room AI can run, whatever it is: most AIs cannot render a page, so they "review the markup by
 * hand" and say done. Seen live 11-24: a bakery page's "Menu" and "Find us" headings were cream text on a cream panel,
 * and a florist page was 720px wide on a 390px phone with a list that wrapped one word per line.
 *
 * checkPage reads one HTML file and its local CSS the way a 390px-wide phone would (media queries included), and lists
 * plain-English problems: no viewport tag, things wider than the phone, text too close in color to its background, and
 * text boxes so narrow that words stack. It is a heuristic, tuned to say little rather than cry wolf: anything it cannot
 * work out (images behind text, CSS functions, scripts) it skips. Pure and dependency-free, so the bridge and the host
 * can both run it.
 */

/** The phone the page is checked on: about the width of most phones in portrait. */
export const PAGE_CHECK_PHONE_WIDTH = 390;
/** At most this many problems come back, worst first. */
export const PAGE_CHECK_MAX_PROBLEMS = 5;
/** What check_page says when it finds nothing, so nobody mistakes it for a visual review. */
export const PAGE_CHECK_CLEAN = 'No problems found (this is a quick check, not a visual review).';

const WIDE_PX = 400;
const NARROW_PX = 120;
const MAX_HTML_CHARS = 2_000_000;
const MAX_ELEMENTS = 5_000;

/** The local stylesheets an HTML file links to (href values as written), leaving out web addresses and data URLs. */
export function linkedStylesheets(html: string): string[] {
  const out: string[] = [];
  for (const m of html.slice(0, MAX_HTML_CHARS).replace(/<!--[\s\S]*?-->/g, '').matchAll(/<link\b[^>]*>/gi)) {
    const clean = localSheet(parseAttrs(m[0].slice(5)));
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/** A <link>'s local stylesheet path (query and hash dropped), or null when it is not one. */
function localSheet(attrs: Map<string, string>): string | null {
  if (!/(^|\s)stylesheet(\s|$)/i.test(attrs.get('rel') ?? '')) return null;
  const href = (attrs.get('href') ?? '').trim();
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return null;
  return href.split(/[?#]/)[0] || null;
}

/**
 * Plain-English problems in one page, worst first, at most PAGE_CHECK_MAX_PROBLEMS. `css` is the text of the page's
 * linked local stylesheets, in the order the page links them. An empty list means it found nothing, not that the page
 * is fine: say so with PAGE_CHECK_CLEAN.
 */
export function checkPage(html: string, css: string | string[] = []): string[] {
  const source = html.slice(0, MAX_HTML_CHARS);
  const doc = parseHtml(source);
  // The cascade follows document order: <style> blocks and linked sheets interleave as the page has them. `css` lines up
  // with linkedStylesheets(html) (one entry per link, '' for one that could not be read); otherwise links go first.
  const links = linkedStylesheets(html);
  let sheets: string[];
  if (Array.isArray(css) && css.length === links.length) {
    const byHref = new Map(links.map((href, i) => [href, css[i] ?? '']));
    sheets = doc.sheets.flatMap(item => {
      if ('style' in item) return [item.style];
      // Linked twice: the browser applies it at each place, so a later link can win over a <style> in between.
      const text = byHref.get(item.link);
      // A sheet linked for print or for wider screens does not apply on the phone.
      if (text === undefined || (item.media && !mediaMatchesPhone(item.media))) return [];
      return [text];
    });
  } else sheets = [...(Array.isArray(css) ? css : [css]), ...doc.styles];
  const rules: Rule[] = [];
  let order = 0;
  for (const sheet of sheets) for (const r of parseCss(sheet)) rules.push({ ...r, order: order++ });
  const ctx = new Context(doc, rules);
  const found: Problem[] = [];
  if (/<(?:!doctype|html|head)\b/i.test(source) && !/<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i.test(source)) {
    found.push({ rank: 90, key: 'viewport', text: 'The page has no <meta name="viewport"> tag, so phones show it as a tiny zoomed-out desktop page. ' +
      'Add <meta name="viewport" content="width=device-width, initial-scale=1"> inside <head>.' });
  }
  wideProblems(ctx, found);
  contrastProblems(ctx, found);
  narrowProblems(ctx, found);
  const seen = new Set<string>();
  return found.sort((a, b) => b.rank - a.rank).filter(p => !seen.has(p.key) && !!seen.add(p.key))
    .slice(0, PAGE_CHECK_MAX_PROBLEMS).map(p => p.text);
}

type Problem = { rank: number; key: string; text: string };

// ---------------------------------------------------------------- HTML

interface El { tag: string; id: string; classes: string[]; attrs: Map<string, string>; parent: El | null; children: El[]; text: string; inline: Decl[] }
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const MEDIA = new Set(['img', 'video', 'picture', 'canvas', 'svg', 'iframe', 'object', 'embed']);
/** Pictures that can sit behind text: a container holding one is skipped for colors. */
const BEHIND = new Set(['img', 'video', 'picture', 'canvas']);

function parseAttrs(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of text.matchAll(/([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function parseHtml(html: string): { root: El; all: El[]; styles: string[]; sheets: Array<{ style: string } | { link: string; media: string }> } {
  const root: El = { tag: '#root', id: '', classes: [], attrs: new Map(), parent: null, children: [], text: '', inline: [] };
  const all: El[] = [];
  const styles: string[] = [];
  const sheets: Array<{ style: string } | { link: string; media: string }> = [];
  let cur = root;
  const re = /<!--[\s\S]*?-->|<(script|style|template|textarea)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<![^>]*>|([^<]+|<)/g;
  for (const m of html.matchAll(re)) {
    if (m[1]) {
      // A <style media="..."> block for print or wider screens does not apply on the phone.
      const media = (parseAttrs(m[2] ?? '').get('media') ?? '').trim();
      if (m[1].toLowerCase() === 'style' && (!media || mediaMatchesPhone(media))) { styles.push(m[3] ?? ''); sheets.push({ style: m[3] ?? '' }); }
      continue;
    }
    if (m[7] !== undefined) { cur.text += decode(m[7]); continue; }
    if (m[4]) {
      const tag = m[4].toLowerCase();
      for (let at: El | null = cur; at && at !== root; at = at.parent) if (at.tag === tag) { cur = at.parent ?? root; break; }
      continue;
    }
    if (!m[5] || all.length >= MAX_ELEMENTS) continue;
    const tag = m[5].toLowerCase();
    const attrs = parseAttrs(m[6] ?? '');
    if (tag === 'link') { const link = localSheet(attrs); if (link) sheets.push({ link, media: (attrs.get('media') ?? '').trim() }); }
    // A new list item or paragraph closes the open one, as browsers do.
    if ((tag === 'li' || tag === 'p') && cur.tag === tag) cur = cur.parent ?? root;
    const el: El = { tag, id: attrs.get('id') ?? '', classes: (attrs.get('class') ?? '').split(/\s+/).filter(Boolean), attrs, parent: cur, children: [], text: '',
      inline: parseDecls(attrs.get('style') ?? '') };
    cur.children.push(el); all.push(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[6] ?? '')) cur = el;
  }
  return { root, all, styles, sheets };
}

function decode(text: string): string {
  return text.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

function textOf(el: El): string {
  return (el.text + el.children.map(textOf).join(' ')).replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------- CSS

interface Decl { prop: string; value: string; important: boolean }
interface Rule {
  selectors: string[]; decls: Decl[]; /** Every enclosing @media query (all must apply). */ media: string[]; order: number;
  /** The cascade layer (@layer) the rule sits in, null when unlayered. Layers rank above specificity. */ layer: string | null;
}

function stripComments(css: string): string { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }

/** Splits at a character outside parentheses, brackets and quotes. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (c === sep && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out;
}

function parseDecls(text: string): Decl[] {
  const out: Decl[] = [];
  for (const part of splitTop(text, ';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const prop = part.slice(0, at).trim().toLowerCase();
    let value = part.slice(at + 1).trim();
    const important = /!\s*important\s*$/i.test(value);
    if (important) value = value.replace(/!\s*important\s*$/i, '').trim();
    if (prop && value) out.push({ prop: prop.startsWith('--') ? part.slice(0, at).trim() : prop, value, important });
  }
  return out;
}

let anonLayers = 0;
function parseCss(css: string, media: string[] = [], layer: string | null = null): Omit<Rule, 'order'>[] {
  const text = stripComments(css);
  const out: Omit<Rule, 'order'>[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i), semi = text.indexOf(';', i);
    // A statement at-rule (@import, @charset, @layer a, b;) before the next block, or with no block after it.
    if (semi >= 0 && (open < 0 || semi < open) && text.slice(i, semi).trim().startsWith('@')) {
      // @layer a, b; fixes the layers' order: an empty rule per name keeps that order for the cascade.
      const statement = text.slice(i, semi).trim();
      if (/^@layer\b/i.test(statement)) for (const name of statement.slice(6).split(',').map(n => n.trim()).filter(Boolean))
        out.push({ selectors: [], decls: [], media, layer: layer ? `${layer}.${name}` : name });
      i = semi + 1; continue;
    }
    if (open < 0) break;
    let depth = 1, j = open + 1, quote = '';
    for (; j < text.length && depth > 0; j++) {
      const c = text[j]!;
      if (quote) { if (c === quote && text[j - 1] !== '\\') quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    const prelude = text.slice(i, open).trim();
    const body = text.slice(open + 1, j - 1);
    i = j;
    if (prelude.startsWith('@')) {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? '';
      if (name === 'media') {
        const q = prelude.slice(6).trim();
        out.push(...parseCss(body, [...media, q], layer));
      } else if (name === 'layer') {
        const own = prelude.slice(6).trim() || `#anon${anonLayers++}`;
        const name = layer ? `${layer}.${own}` : own;
        // The layer's place in the order is where it first appears, even as an empty block.
        out.push({ selectors: [], decls: [], media, layer: name }, ...parseCss(body, media, name));
      } else if (name === 'supports' && !/\bnot\b/i.test(prelude)) out.push(...parseCss(body, media, layer));
      // @supports not (...) is a fallback for browsers phones no longer are: its rules are not read.
      continue; // @keyframes, @font-face, @container, @page: not layout this check reads
    }
    if (!prelude) continue;
    out.push(...styleRule(splitTop(prelude, ',').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean), body, media, layer));
  }
  return out;
}

/**
 * A style rule, with CSS nesting: the rule's own declarations, then each nested rule under the parent's selectors
 * (`&` is the parent, or a plain selector sits inside it). Nested @media and @supports apply to the same selectors.
 */
function styleRule(selectors: string[], body: string, media: string[], layer: string | null): Omit<Rule, 'order'>[] {
  // Declarations and nested blocks keep their order: a declaration after a nested block wins over it.
  const out: Omit<Rule, 'order'>[] = [];
  let own = '', start = 0, depth = 0, quote = '', open = -1;
  const flush = () => { const decls = parseDecls(own); if (decls.length || !out.length) out.push({ selectors, decls, media, layer }); own = ''; };
  for (let k = 0; k < body.length; k++) {
    const c = body[k]!;
    if (quote) { if (c === quote && body[k - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{') { if (depth++ === 0) open = k; }
    else if (c === '}' && depth > 0) {
      if (--depth === 0) { flush(); out.push(...nestedRule(selectors, body.slice(start, open).trim(), body.slice(open + 1, k), media, layer)); start = k + 1; }
    } else if (c === ';' && depth === 0) { own += body.slice(start, k + 1); start = k + 1; }
  }
  if (depth === 0) own += body.slice(start);
  flush();
  return out;
}
function nestedRule(selectors: string[], prelude: string, inner: string, media: string[], layer: string | null): Omit<Rule, 'order'>[] {
  if (!prelude) return [];
  if (prelude.startsWith('@')) {
    // A nested @media (or @supports) block holds declarations and rules for the same selectors, under its condition.
    const at = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? '';
    if (at === 'media') return styleRule(selectors, inner, [...media, prelude.slice(6).trim()], layer);
    if (at === 'supports' && !/\bnot\b/i.test(prelude)) return styleRule(selectors, inner, media, layer);
    return [];
  }
  // Under a selector list, `&` is :is(list), with the specificity of its most specific entry: kept as :is(), which the
  // check cannot match, so what those rules set is not guessed (review of #338).
  const parents = selectors.length > 1 ? [`:is(${selectors.join(', ')})`] : selectors;
  const inside = splitTop(prelude, ',').map(s => s.trim()).filter(Boolean)
    .flatMap(child => parents.map(parent => (child.includes('&') ? child.replace(/&/g, parent) : `${parent} ${child}`).replace(/\s+/g, ' ')));
  return styleRule(inside, inner, media, layer);
}

/** Whether a media query applies on the check's phone, in portrait, light mode, on screen. Unknown features: no. */
export function mediaMatchesPhone(query: string, width = PAGE_CHECK_PHONE_WIDTH): boolean {
  return splitTop(query, ',').some(alt => mediaAlt(alt.trim().toLowerCase(), width));
}
function mediaAlt(q: string, width: number): boolean {
  if (!q) return true;
  // `not <query>` applies when the query, read on the check's phone, does not; when the check cannot tell, the rules stay out.
  const not = /^not\s+/.exec(q);
  if (not) return mediaQuery(q.slice(not[0].length), width) === false;
  return mediaQuery(q, width) === true;
}
/** true or false on the check's phone, or null when a term is one the check does not know. */
function mediaQuery(q: string, width: number): boolean | null {
  let known = true;
  for (const term of q.replace(/^only\s+/, '').split(/\s+and\s+/)) {
    const r = mediaTerm(term.trim(), width);
    if (r === false) return false;
    if (r === null) known = false;
  }
  return known ? true : null;
}
function mediaTerm(t: string, width: number): boolean | null {
  if (!t || t === 'screen' || t === 'all') return true;
  if (t === 'print' || t === 'speech') return false;
  const f = /^\(\s*([\w-]+)\s*(?::\s*([^)]+))?\)$/.exec(t);
  if (!f) {
    // Range syntax: (width <= 600px), (width < 600px), (width >= 600px)
    const r = /^\(\s*width\s*(<=|<|>=|>)\s*([\d.]+)(px|em|rem)\s*\)$/.exec(t);
    if (!r) return null;
    const v = Number(r[2]) * (r[3] === 'px' ? 1 : 16);
    return r[1] === '<=' ? width <= v : r[1] === '<' ? width < v : r[1] === '>=' ? width >= v : width > v;
  }
  const [, feature, raw = ''] = f;
  const v = raw.trim();
  const len = /^([\d.]+)(px|em|rem)$/.exec(v);
  const px = len ? Number(len[1]) * (len[2] === 'px' ? 1 : 16) : NaN;
  switch (feature) {
    case 'max-width': case 'max-device-width': return Number.isNaN(px) ? null : width <= px;
    case 'min-width': case 'min-device-width': return Number.isNaN(px) ? null : width >= px;
    case 'orientation': return v === 'portrait' ? true : v === 'landscape' ? false : null;
    case 'prefers-color-scheme': return v === 'light' ? true : v === 'dark' ? false : null;
    case 'prefers-reduced-motion': return v === 'no-preference' ? true : v === 'reduce' ? false : null;
    case 'hover': return v === 'none' ? true : v === 'hover' ? false : null;
    case 'pointer': return v === 'coarse' ? true : v === 'fine' || v === 'none' ? false : null;
    default: return null;
  }
}

// ---------------------------------------------------------------- selectors

type Compound = { tag: string | null; ids: string[]; classes: string[]; attrs: { name: string; value: string | null }[]; first?: true; last?: true; root?: true };
type Selector = { parts: Compound[]; combinators: string[]; spec: [number, number, number] };
/** Pseudo-classes that are a state (hover, focus...) or a part the check cannot see: rules with them do not count for colors. */
const STATE_PSEUDO = /^(?:hover|focus|focus-within|focus-visible|active|visited|target|checked|disabled|invalid|placeholder-shown|empty)$/;

/**
 * A selector the check can match, or null when it cannot (sibling combinators, :not(), :nth-child()...) or when it
 * is a state or a part the check does not see (:hover, ::before): those rules are left out.
 */
function parseSelector(text: string): Selector | null {
  const tokens = text.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
  const parts: Compound[] = [], combinators: string[] = [];
  const spec: [number, number, number] = [0, 0, 0];
  let pending = ' ';
  for (const token of tokens) {
    if (token === '>') { pending = '>'; continue; }
    if (token === '+' || token === '~' || /[+~]/.test(token.replace(/\[[^\]]*\]|\([^)]*\)/g, ''))) return null;
    const c: Compound = { tag: null, ids: [], classes: [], attrs: [] };
    const re = /([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]|(::?)([\w-]+)(\([^)]*\))?|(.)/g;
    let pos = 0;
    for (const m of token.matchAll(re)) {
      if (m.index !== pos) return null;
      pos = m.index + m[0].length;
      if (m[12] !== undefined) return null;
      if (m[1]) { if (pos !== m[0].length) return null; if (m[1] !== '*') { c.tag = m[1].toLowerCase(); spec[2]++; } }
      else if (m[2]) { c.ids.push(m[2]); spec[0]++; }
      else if (m[3]) { c.classes.push(m[3]); spec[1]++; }
      else if (m[4]) {
        if (m[5] && m[5] !== '=') return null;
        c.attrs.push({ name: m[4].toLowerCase(), value: m[5] ? (m[6] ?? m[7] ?? m[8] ?? '') : null }); spec[1]++;
      } else if (m[9]) {
        const name = m[10]!.toLowerCase();
        if (m[9] === '::' || ['before', 'after', 'first-line', 'first-letter'].includes(name)) return null;
        if (STATE_PSEUDO.test(name)) return null;
        if (name === 'root') { c.root = true; spec[1]++; }
        else if (name === 'first-child') { c.first = true; spec[1]++; }
        else if (name === 'last-child') { c.last = true; spec[1]++; }
        else if (name === 'link' || name === 'any-link') spec[1]++;
        else return null;
      }
    }
    if (pos !== token.length) return null;
    if (parts.length) combinators.push(pending);
    parts.push(c);
    pending = ' ';
  }
  return parts.length ? { parts, combinators, spec } : null;
}

function compoundMatches(c: Compound, el: El): boolean {
  if (c.tag && c.tag !== el.tag) return false;
  if (c.root && el.tag !== 'html') return false;
  if (c.ids.some(id => id !== el.id)) return false;
  if (c.classes.some(cls => !el.classes.includes(cls))) return false;
  if (c.attrs.some(a => !el.attrs.has(a.name) || (a.value !== null && el.attrs.get(a.name) !== a.value))) return false;
  const siblings = el.parent?.children ?? [el];
  if (c.first && siblings[0] !== el) return false;
  if (c.last && siblings.at(-1) !== el) return false;
  return true;
}

function selectorMatches(s: Selector, el: El, i = s.parts.length - 1): boolean {
  if (!compoundMatches(s.parts[i]!, el)) return false;
  if (i === 0) return true;
  const comb = s.combinators[i - 1];
  for (let up = el.parent; up && up.tag !== '#root'; up = up.parent) {
    if (selectorMatches(s, up, i - 1)) return true;
    if (comb === '>') return false;
  }
  return false;
}

// ---------------------------------------------------------------- cascade

type Matched = { decl: Decl; score: number[] };

class Context {
  readonly phone: Rule[];
  private readonly matched = new Map<El, Matched[]>();
  readonly vars = new Map<string, string>();
  /** Custom properties some element sets for itself: their value depends on where they are read, so they are not guessed. */
  private readonly localVars = new Set<string>();
  readonly doc: { root: El; all: El[] };
  /** Properties a rule the check cannot read may set on the element. */
  private readonly unsure = new Map<El, Set<string>>();
  unsureOf(el: El, props: string[]): boolean { const set = this.unsure.get(el); return !!set && props.some(p => set.has(p)); }
  /** Some rule or inline style sets a font size, so em lengths are not taken as 16px. */
  readonly fontScaled: boolean;
  /** The root (html, :root) has its own font size, so rem lengths are not taken as 16px either. */
  readonly rootFontScaled: boolean;
  constructor(doc: { root: El; all: El[] }, rules: Rule[]) {
    this.doc = doc;
    this.phone = rules.filter(r => r.media.every(q => mediaMatchesPhone(q)));
    const setsFont = (d: Decl) => d.prop === 'font-size' || d.prop === 'font';
    this.fontScaled = rules.some(r => r.decls.some(setsFont)) || doc.all.some(el => el.inline.some(setsFont));
    // Any rule that could match the root counts: one that matches the page's <html> (or would match a bare one), or a
    // selector the check cannot read.
    const html = doc.all.find(el => el.tag === 'html') ??
      { tag: 'html', id: '', classes: [], attrs: new Map(), parent: null, children: [], text: '', inline: [] } as El;
    this.rootFontScaled = rules.some(r => r.decls.some(setsFont) && r.selectors.some(sel => {
      const parsed = parseSelector(sel);
      return !parsed || selectorMatches(parsed, html);
    })) || html.inline.some(setsFont);
    // Layers rank by first appearance among their siblings, and a layer's own rules beat its sublayers; unlayered
    // rules beat every layer (for !important, all of it reversed).
    const children = new Map<string, string[]>();
    for (const r of rules) {
      if (r.layer === null) continue;
      const parts = r.layer.split('.');
      for (let i = 0; i < parts.length; i++) {
        const parent = parts.slice(0, i).join('.'), list = children.get(parent) ?? [];
        if (!list.includes(parts[i]!)) list.push(parts[i]!);
        children.set(parent, list);
      }
    }
    const pathKey = (layer: string | null): number[] => {
      if (layer === null) return [Infinity];
      const parts = layer.split('.');
      return [...parts.map((part, i) => children.get(parts.slice(0, i).join('.'))!.indexOf(part)), Infinity];
    };
    const keys = [...new Set(rules.map(r => r.layer))].map(layer => ({ layer, key: pathKey(layer) }))
      .sort((x, y) => compare(x.key, y.key));
    const levels = new Map(keys.map(({ layer }, i) => [layer, i] as const));
    const rank = (r: Rule, important: boolean) => {
      const normal = levels.get(r.layer)!;
      return important ? keys.length - normal : normal;
    };
    const seenVars = new Map<string, string>();
    for (const r of this.phone) {
      // A custom property set inside a layer is not guessed: which one wins depends on layer order.
      const global = r.layer === null && r.selectors.length > 0 && r.selectors.every(s => /^(?::root|html|body|\*)$/i.test(s));
      for (const d of r.decls) if (d.prop.startsWith('--')) {
        // Root values that disagree are not guessed: which wins depends on !important and specificity (review of #338).
        if (global && (!seenVars.has(d.prop) || seenVars.get(d.prop) === d.value)) { seenVars.set(d.prop, d.value); this.vars.set(d.prop, d.value); }
        else this.localVars.add(d.prop);
      }
    }
    for (const el of doc.all) for (const d of el.inline) if (d.prop.startsWith('--')) this.localVars.add(d.prop);
    const parsed = this.phone.flatMap(r => r.selectors.map(text => ({ r, s: parseSelector(text) })).filter(x => x.s));
    // A rule the check cannot read (:not(), :nth-child(), siblings...) may still win on an element: the properties it
    // sets there are not guessed (review of #338). It is matched loosely, without the parts that cannot be read.
    for (const r of this.phone) for (const text of r.selectors) {
      if (parseSelector(text)) continue;
      const pseudos = [...text.matchAll(/(::?)([\w-]+)/g)];
      if (pseudos.some(([, colons, name]) => colons === '::' || /^(?:before|after|first-line|first-letter)$/i.test(name!) || STATE_PSEUDO.test(name!.toLowerCase()))) continue;
      let loose = text;
      for (let i = 0; i < 5 && /:[\w-]+\([^()]*\)/.test(loose); i++) loose = loose.replace(/:[\w-]+\([^()]*\)/g, '');
      loose = loose.replace(/:[\w-]+/g, '');
      // A sibling combinator: the targets are what follows the last one (a superset), wherever the earlier parts sit.
      const sib = Math.max(loose.lastIndexOf('+'), loose.lastIndexOf('~'));
      if (sib >= 0 && !/\[[^\]]*$/.test(loose.slice(0, sib))) loose = loose.slice(sib + 1);
      loose = loose.replace(/\s+/g, ' ').trim();
      // Null when even the loose form cannot be read: then every element counts.
      const sel = parseSelector(loose || '*');
      for (const el of doc.all) {
        if (sel && !selectorMatches(sel, el)) continue;
        const set = this.unsure.get(el) ?? new Set<string>();
        for (const d of r.decls) set.add(d.prop);
        this.unsure.set(el, set);
      }
    }
    for (const el of doc.all) {
      const list: Matched[] = [];
      for (const { r, s } of parsed) if (selectorMatches(s!, el)) for (const decl of r.decls) list.push({ decl, score: [decl.important ? 1 : 0, 0, rank(r, decl.important), ...s!.spec, r.order] });
      for (const decl of el.inline) list.push({ decl, score: [decl.important ? 1 : 0, 1, 0, 0, 0, 0, Number.MAX_SAFE_INTEGER] });
      this.matched.set(el, list);
    }
  }
  /** The winning declaration among `props` on this element, at rest (no hover or focus) on the phone. */
  decl(el: El, props: string[]): Decl | null {
    let best: Matched | null = null;
    for (const m of this.matched.get(el) ?? []) {
      if (!props.includes(m.decl.prop)) continue;
      if (!best || compare(m.score, best.score) >= 0) best = m;
    }
    return best?.decl ?? null;
  }
  value(el: El, prop: string): string | null {
    // A rule the check cannot read may set it: not guessed, for sizes as for colors (review of #338).
    if (this.unsureOf(el, [prop])) return null;
    const d = this.decl(el, [prop]);
    return d ? this.resolve(d.value) : null;
  }
  /** var(--x) from the page's root custom properties; null when a variable cannot be resolved. */
  resolve(value: string, depth = 0): string | null {
    if (!value.includes('var(')) return value.trim();
    if (depth > 5) return null;
    let failed = false;
    const out = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_, name: string, fallback?: string) => {
      const v = this.localVars.has(name) ? undefined : this.vars.get(name) ?? fallback?.trim();
      if (v === undefined) { failed = true; return ''; }
      return v;
    });
    return failed ? null : this.resolve(out, depth + 1);
  }
  hidden(el: El): boolean {
    for (let at: El | null = el; at && at.tag !== '#root'; at = at.parent) {
      if (['head', 'title', 'meta', 'noscript', 'template'].includes(at.tag) || at.attrs.has('hidden')) return true;
      if (this.value(at, 'display') === 'none' || this.value(at, 'visibility') === 'hidden') return true;
    }
    return false;
  }
}
function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

// ---------------------------------------------------------------- sizes

/**
 * A plain length in px (px, em and rem at 16px), or null for anything else (%, vw, calc, auto...). When the page sets
 * a font size anywhere, em and rem are not guessed either (review of #338: html { font-size: 62.5% } made 36rem 360px).
 */
function px(value: string | null, ctx: { fontScaled: boolean; rootFontScaled: boolean }): number | null {
  const m = value ? /^(-?[\d.]+)(px|em|rem)$/i.exec(value.trim()) : null;
  if (!m) return value?.trim() === '0' ? 0 : null;
  const unit = m[2]!.toLowerCase();
  if ((unit === 'em' && ctx.fontScaled) || (unit === 'rem' && ctx.rootFontScaled)) return null;
  return Number(m[1]) * (m[2]!.toLowerCase() === 'px' ? 1 : 16);
}

function label(el: El): string {
  const cls = el.classes.length ? `.${el.classes.slice(0, 2).join('.')}` : '';
  return `${el.tag}${el.id ? `#${el.id}` : ''}${cls}`;
}

function inFlexRow(ctx: Context, el: El): boolean {
  const p = el.parent;
  if (!p || p.tag === '#root') return false;
  const display = ctx.value(p, 'display') ?? '';
  if (!/\b(?:inline-)?flex\b/.test(display)) return false;
  const dir = ctx.value(p, 'flex-direction') ?? (ctx.value(p, 'flex-flow') ?? '');
  return !/column/.test(dir);
}

function flexShrinks(ctx: Context, el: El): boolean {
  const shrink = ctx.value(el, 'flex-shrink');
  if (shrink !== null) return shrink.trim() !== '0';
  const flex = ctx.value(el, 'flex');
  if (!flex) return true;
  if (flex === 'none') return false;
  const parts = flex.trim().split(/\s+/);
  return !(parts.length >= 2 && parts[1] === '0');
}

function flexGrows(ctx: Context, el: El): boolean {
  const grow = ctx.value(el, 'flex-grow');
  if (grow !== null) return Number(grow) > 0;
  const flex = ctx.value(el, 'flex')?.trim();
  if (!flex || flex === 'none' || flex === 'initial') return false;
  const first = Number(flex.split(/\s+/)[0]);
  return flex === 'auto' || (!Number.isNaN(first) ? first > 0 : false);
}

function flexBasis(ctx: Context, el: El): number | null {
  const basis = px(ctx.value(el, 'flex-basis'), ctx);
  if (basis !== null) return basis;
  const flex = ctx.value(el, 'flex')?.trim().split(/\s+/);
  return flex && flex.length === 3 ? px(flex[2]!, ctx) : null;
}

function scrollsInside(ctx: Context, el: El): boolean {
  for (let up = el.parent; up && up.tag !== '#root'; up = up.parent) {
    const o = `${ctx.value(up, 'overflow') ?? ''} ${ctx.value(up, 'overflow-x') ?? ''}`;
    if (/\b(?:auto|scroll|hidden|clip)\b/.test(o)) return true;
  }
  return false;
}

/** The fixed width a grid's columns add up to, when every column is fixed (no fr, %, auto or minmax). */
function gridWidth(ctx: Context, el: El): number | null {
  const display = ctx.value(el, 'display') ?? '';
  if (!/\bgrid\b/.test(display)) return null;
  const cols = ctx.value(el, 'grid-template-columns');
  if (!cols || /minmax|auto|fr\b|%|vw|min-content|max-content|fit-content|calc|subgrid/i.test(cols)) return null;
  const expanded = cols.replace(/repeat\(\s*(\d+)\s*,\s*([^)]+)\)/gi, (_, n: string, track: string) => Array(Math.min(Number(n), 50)).fill(track.trim()).join(' '));
  const tracks = expanded.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/);
  let sum = 0;
  for (const t of tracks) { const v = px(t, ctx); if (v === null) return null; sum += v; }
  const gap = px((ctx.value(el, 'column-gap') ?? ctx.value(el, 'gap')?.trim().split(/\s+/).at(-1)) ?? null, ctx) ?? 0;
  return sum + gap * Math.max(0, tracks.length - 1);
}

function wideProblems(ctx: Context, found: Problem[]): void {
  const wide = new Set<El>();
  const insideWide = (el: El) => { for (let up = el.parent; up; up = up.parent) if (wide.has(up)) return true; return false; };
  for (const el of ctx.doc.all) {
    if (['html', 'head', 'svg', 'path', 'g'].includes(el.tag) || insideWide(el) || ctx.hidden(el) || scrollsInside(ctx, el)) continue;
    const maxW = ctx.value(el, 'max-width');
    const capped = maxW !== null && (/%|vw|vmin/.test(maxW) || (ctx.fontScaled && /\dem\s*$/i.test(maxW)) || (ctx.rootFontScaled && /rem\s*$/i.test(maxW)) || (px(maxW, ctx) ?? Infinity) <= WIDE_PX);
    const shrinks = inFlexRow(ctx, el) && flexShrinks(ctx, el);
    // width and min-width do nothing on inline text (a span), unless a flex or grid parent makes it a box.
    const display = ctx.value(el, 'display');
    // display: contents makes no box of its own: its width, basis and grid columns do nothing (its children are checked).
    if (display === 'contents') continue;
    const parentDisplay = el.parent ? ctx.value(el.parent, 'display') ?? '' : '';
    const inline = ((display === null && INLINE_TAGS.has(el.tag)) || display === 'inline') && !/\b(?:inline-)?(?:flex|grid)\b/.test(parentDisplay);
    const checks: [string, number | null, boolean][] = [
      ['min-width', inline ? null : px(ctx.value(el, 'min-width'), ctx), false],
      ['width', inline ? null : px(ctx.value(el, 'width'), ctx), capped || shrinks],
      ['flex-basis', inFlexRow(ctx, el) ? flexBasis(ctx, el) : null, capped || shrinks],
    ];
    for (const [prop, value, fine] of checks) {
      if (value === null || value <= WIDE_PX || fine) continue;
      wide.add(el);
      found.push({ rank: 80, key: `wide:${label(el)}:${prop}`, text: `${label(el)} has ${prop}: ${Math.round(value)}px, wider than a phone screen (about ${PAGE_CHECK_PHONE_WIDTH}px), ` +
        'so the page may scroll sideways on phones. Use max-width with width: 100%, or change it in a @media (max-width: 600px) rule.' });
      break;
    }
    const grid = gridWidth(ctx, el);
    // A grid that scrolls or clips its own tracks (a sideways gallery) does not push the page wider.
    const ownOverflow = `${ctx.value(el, 'overflow') ?? ''} ${ctx.value(el, 'overflow-x') ?? ''}`;
    if (grid !== null && grid > WIDE_PX && !wide.has(el) && !/\b(?:auto|scroll|hidden|clip)\b/.test(ownOverflow)) {
      wide.add(el);
      found.push({ rank: 80, key: `wide:${label(el)}:grid`, text: `${label(el)} has fixed grid columns that add up to ${Math.round(grid)}px, ` +
        `wider than a phone screen (about ${PAGE_CHECK_PHONE_WIDTH}px), so the page may scroll sideways on phones. Use fr or minmax() columns, or one column in a @media (max-width: 600px) rule.` });
    }
  }
}

const INLINE_TAGS = new Set(['span', 'a', 'em', 'strong', 'b', 'i', 'small', 'code', 'label', 'abbr', 'cite', 'q', 'sub', 'sup', 'time', 'mark', 'u', 's', 'br']);
function narrowProblems(ctx: Context, found: Problem[]): void {
  for (const el of ctx.doc.all) {
    if (MEDIA.has(el.tag) || ['button', 'input', 'select', 'textarea', 'html', 'body', 'head'].includes(el.tag) || ctx.hidden(el)) continue;
    const display = ctx.value(el, 'display');
    if ((display === null && INLINE_TAGS.has(el.tag)) || display === 'inline' || display === 'contents') continue;
    if (/nowrap|pre\b/.test(ctx.value(el, 'white-space') ?? '') || ctx.value(el, 'writing-mode')) continue;
    const words = textOf(el).trim().split(/\s+/).filter(w => /\w/.test(w));
    if (words.length < 3) continue;
    let narrowest: [string, number] | null = null;
    // A flex item that grows takes the room its row has, whatever its width or basis says.
    const grows = inFlexRow(ctx, el) && flexGrows(ctx, el);
    for (const prop of grows ? ['max-width'] : ['width', 'max-width', 'flex-basis']) {
      const v = prop === 'flex-basis' ? (inFlexRow(ctx, el) ? flexBasis(ctx, el) : null) : px(ctx.value(el, prop), ctx);
      if (v !== null && v > 0 && v < NARROW_PX && (!narrowest || v < narrowest[1])) narrowest = [prop, v];
    }
    if (!narrowest) continue;
    // A min-width wins over a smaller width or max-width: the box renders at least that wide.
    const minRaw = ctx.value(el, 'min-width')?.trim() ?? '';
    if (minRaw && !/^(?:auto|0(?:px)?|initial|unset|revert(?:-layer)?)$/.test(minRaw)) {
      const min = px(minRaw, ctx);
      if (min === null || min >= NARROW_PX) continue;
      if (min > narrowest[1]) narrowest = ['min-width', min];
    }
    // Its own words fit on one line: a short label in a small box is fine.
    if (words.join(' ').length * 7 <= narrowest[1]) continue;
    found.push({ rank: 50, key: `narrow:${label(el)}`, text: `${label(el)} ("${clip(words.join(' '), 40)}") has ${narrowest[0]}: ${Math.round(narrowest[1])}px, ` +
      'so its text may wrap one word per line. Give it more room (for example max-width in % or a wider fixed width).' });
  }
}

// ---------------------------------------------------------------- colors

type RGBA = [number, number, number, number];
const NAMED: Record<string, string> = {
  black: '000000', white: 'ffffff', red: 'ff0000', green: '008000', blue: '0000ff', yellow: 'ffff00', orange: 'ffa500',
  purple: '800080', gray: '808080', grey: '808080', silver: 'c0c0c0', maroon: '800000', navy: '000080', teal: '008080',
  olive: '808000', lime: '00ff00', aqua: '00ffff', cyan: '00ffff', fuchsia: 'ff00ff', magenta: 'ff00ff', pink: 'ffc0cb',
  brown: 'a52a2a', beige: 'f5f5dc', ivory: 'fffff0', linen: 'faf0e6', wheat: 'f5deb3', cornsilk: 'fff8dc', oldlace: 'fdf5e6',
  floralwhite: 'fffaf0', seashell: 'fff5ee', snow: 'fffafa', antiquewhite: 'faebd7', whitesmoke: 'f5f5f5', gainsboro: 'dcdcdc',
  lightgray: 'd3d3d3', lightgrey: 'd3d3d3', darkgray: 'a9a9a9', darkgrey: 'a9a9a9', dimgray: '696969', lavender: 'e6e6fa',
  mintcream: 'f5fffa', honeydew: 'f0fff0', aliceblue: 'f0f8ff', ghostwhite: 'f8f8ff', lemonchiffon: 'fffacd', papayawhip: 'ffefd5',
  blanchedalmond: 'ffebcd', bisque: 'ffe4c4', moccasin: 'ffe4b5', peachpuff: 'ffdab9', mistyrose: 'ffe4e1', lavenderblush: 'fff0f5',
  khaki: 'f0e68c', tan: 'd2b48c', gold: 'ffd700', coral: 'ff7f50', salmon: 'fa8072', tomato: 'ff6347', crimson: 'dc143c',
  darkred: '8b0000', darkgreen: '006400', darkblue: '00008b', midnightblue: '191970', indigo: '4b0082', chocolate: 'd2691e',
  sienna: 'a0522d', saddlebrown: '8b4513', darkslategray: '2f4f4f', slategray: '708090', lightyellow: 'ffffe0', lightblue: 'add8e6',
};

export function parseColor(value: string | null): RGBA | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'transparent') return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)?.[1] ?? NAMED[v];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map(c => c + c).join('') : hex;
    if (full.length !== 6 && full.length !== 8) return null;
    const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
  }
  const fn = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(v);
  if (!fn) return null;
  const parts = fn[2]!.replace(/\s*\/\s*/, ' / ').split(/[\s,]+/).filter(p => p && p !== '/');
  if (parts.length < 3) return null;
  const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]);
  if (fn[1]!.startsWith('rgb')) {
    const ch = parts.slice(0, 3).map(p => p.endsWith('%') ? Number(p.slice(0, -1)) * 2.55 : Number(p));
    if (ch.some(Number.isNaN) || Number.isNaN(alpha)) return null;
    return [ch[0]!, ch[1]!, ch[2]!, alpha];
  }
  const h = Number(parts[0]!.replace(/deg$/, '')), s = Number(parts[1]!.replace('%', '')) / 100, l = Number(parts[2]!.replace('%', '')) / 100;
  if ([h, s, l, alpha].some(Number.isNaN)) return null;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))));
  return [f(0), f(8), f(4), alpha];
}

/** WCAG 2 contrast ratio between two opaque colors, from 1 (same) to 21 (black on white). */
export function contrastRatio(a: RGBA, b: RGBA): number {
  const lum = ([r, g, bl]: RGBA) => {
    const c = [r, g, bl].map(x => { const s = Math.max(0, Math.min(255, x)) / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const hexOf = ([r, g, b]: RGBA) => `#${[r, g, b].map(x => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`;

/** A background: a color, 'image' (a picture or gradient: the check cannot tell what is behind the text), or null (none set). */
function backgroundOf(ctx: Context, el: El): RGBA | 'image' | 'unknown' | null {
  if (ctx.unsureOf(el, ['background', 'background-color', 'background-image'])) return 'unknown';
  const image = ctx.decl(el, ['background', 'background-image']);
  if (image && /url\(|gradient\(/i.test(image.value)) return 'image';
  if (image?.prop === 'background-image' && !/^none$/i.test(image.value.trim())) return 'image';
  const d = ctx.decl(el, ['background', 'background-color']);
  if (!d) return null;
  const value = ctx.resolve(d.value);
  if (value === null) return 'unknown';
  if (/url\(|gradient\(/i.test(value)) return 'image';
  if (d.prop === 'background-color') return parseColor(value) ?? 'unknown';
  for (const token of splitTop(value, ' ').map(t => t.trim()).filter(Boolean)) {
    const c = parseColor(token);
    if (c) return c;
  }
  return /^(?:none|initial|unset)$/i.test(value.trim()) ? null : 'unknown';
}

const HEADING = /^h[1-6]$/;
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'a', 'span', 'td', 'th', 'dt', 'dd', 'blockquote', 'figcaption', 'label', 'strong', 'em', 'small', 'div', 'address', 'caption', 'summary', 'button']);

function contrastProblems(ctx: Context, found: Problem[]): void {
  const reported = new Set<string>();
  // One problem per text color on a background, naming the first few places it shows.
  const groups = new Map<string, { fg: RGBA; bg: RGBA; heading: boolean; texts: string[]; labels: string[] }>();
  for (const el of ctx.doc.all) {
    if (!TEXT_TAGS.has(el.tag)) continue;
    const own = el.text.replace(/\s+/g, ' ').trim();
    if (!/\w/.test(own) || ctx.hidden(el)) continue;
    const res = textAndBackground(ctx, el);
    if (!res) continue;
    const [fg, bg] = res;
    const heading = HEADING.test(el.tag) || (!!el.parent && HEADING.test(el.parent.tag));
    if (contrastRatio(fg, bg) >= (heading ? 3 : 4.5)) continue;
    const key = `contrast:${hexOf(fg)}:${hexOf(bg)}:${heading}`;
    const group = groups.get(key) ?? { fg, bg, heading, texts: [], labels: [] };
    groups.set(key, group);
    const text = `"${clip(own, 40)}"`;
    if (group.texts.length < 3 && !group.texts.includes(text)) group.texts.push(text);
    if (!group.labels.includes(label(el))) group.labels.push(label(el));
  }
  for (const [key, { fg, bg, heading, texts, labels }] of groups) {
    reported.add(`contrast:${hexOf(fg)}:${hexOf(bg)}`);
    const ratio = contrastRatio(fg, bg);
    const need = heading ? 3 : 4.5;
    const many = texts.length > 1;
    const names = many ? `${texts.slice(0, -1).join(', ')} and ${texts.at(-1)}` : texts[0];
    const what = `${heading ? (many ? 'The headings' : 'The heading') : 'The text'} ${names} (${labels.slice(0, 2).join(', ')})`;
    found.push({ rank: ratio < 1.5 ? 100 : 60 + (heading ? 5 : 0), key, text: `${what} ${many ? 'are' : 'is'} ${hexOf(fg)} on a ${hexOf(bg)} background: contrast ${ratio.toFixed(2)} to 1, ` +
      `${ratio < 1.5 ? `so ${many ? 'they are' : 'it is'} close to invisible` : `so ${many ? 'they are' : 'it is'} hard to read`}. ${heading ? 'Headings need' : 'Body text needs'} at least ${need} to 1: use a darker or lighter text color, or a different background.` });
  }
  // A rule that sets both colors itself, for elements the HTML does not have yet (added by a script).
  for (const r of ctx.phone) {
    const color = [...r.decls].reverse().find(d => d.prop === 'color');
    const back = [...r.decls].reverse().find(d => d.prop === 'background-color' || d.prop === 'background');
    if (!color || !back || /url\(|gradient\(/i.test(back.value) || !r.selectors.some(sel => parseSelector(sel))) continue;
    // Elements the HTML already has were checked with their computed colors above (cascade and phone rules included):
    // a declaration a later rule overrides must not contradict that.
    const parsedSelectors = r.selectors.map(sel => parseSelector(sel));
    if (parsedSelectors.some(sel => sel && ctx.doc.all.some(el => selectorMatches(sel, el)))) continue;
    const fg = parseColor(ctx.resolve(color.value));
    const bgValue = ctx.resolve(back.value);
    const bg = bgValue === null ? null : back.prop === 'background-color' ? parseColor(bgValue) : splitTop(bgValue, ' ').map(t => parseColor(t.trim())).find(Boolean) ?? null;
    if (!fg || !bg || fg[3] < 1 || bg[3] < 1) continue;
    const ratio = contrastRatio(fg, bg);
    const heading = r.selectors.some(s => /\bh[1-6]\b|title|heading/i.test(s.split(' ').at(-1) ?? ''));
    const need = heading ? 3 : 4.5;
    const key = `contrast:${hexOf(fg)}:${hexOf(bg)}`;
    if (ratio >= need || reported.has(key)) continue;
    reported.add(key);
    found.push({ rank: ratio < 1.5 ? 100 : 55, key, text: `The rule "${clip(r.selectors.join(', '), 60)}" sets ${hexOf(fg)} text on a ${hexOf(bg)} background: contrast ${ratio.toFixed(2)} to 1, ` +
      `${ratio < 1.5 ? 'so the text is close to invisible' : 'so it is hard to read'}. ${heading ? 'Headings need' : 'Body text needs'} at least ${need} to 1.` });
  }
}

/** The text color and the background behind it, or null when either cannot be worked out with confidence. */
function textAndBackground(ctx: Context, el: El): [RGBA, RGBA] | null {
  const shadow = `${ctx.value(el, 'text-shadow') ?? 'none'} ${ctx.value(el, '-webkit-text-stroke') ?? 'none'}`;
  if (shadow !== 'none none') return null;
  let fg: RGBA | null = null;
  for (let at: El | null = el; at && at.tag !== '#root'; at = at.parent) {
    if (ctx.unsureOf(at, ['color'])) return null;
    const v = ctx.value(at, 'color');
    if (ctx.decl(at, ['color']) && v === null) return null;
    if (v !== null) {
      if (/^(?:inherit|unset)$/i.test(v)) continue;
      fg = parseColor(v);
      if (!fg) return null;
      break;
    }
    // Links and form controls have their own default colors.
    if (['a', 'button', 'input', 'select', 'textarea'].includes(at.tag)) return null;
  }
  fg ??= [0, 0, 0, 1];
  if (fg[3] < 1) return null;
  for (let at: El | null = el; at && at.tag !== '#root'; at = at.parent) {
    if (at !== el && at.children.some(c => BEHIND.has(c.tag))) return null; // a picture may sit behind the text
    const pos = ctx.value(at, 'position');
    const opacity = ctx.value(at, 'opacity'), blend = ctx.value(at, 'mix-blend-mode');
    if (pos === 'absolute' || pos === 'fixed' || (opacity !== null && opacity !== '1') || (blend !== null && blend !== 'normal')) return null;
    const bg = backgroundOf(ctx, at);
    if (bg === 'image' || bg === 'unknown') return null;
    if (bg && bg[3] === 0) continue;
    if (bg) return bg[3] < 1 ? null : [fg, bg];
  }
  return [fg, [255, 255, 255, 1]]; // nothing set: the browser's white page
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 3);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}
