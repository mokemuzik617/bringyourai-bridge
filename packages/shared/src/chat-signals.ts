import { SECRET_PATTERNS } from './folder.js';
import { addDays, dayIn, isoWeekday } from './pm/planning.js';

/**
 * Chat notes (12-06): the project chat reads itself. Every message the whole project sees is read here, by rules only
 * (no model call, so it costs nothing), for the things a project runs on: asks, bugs, blockers, outages, decisions,
 * promises, dates, money, new scope, files the client owes, status, time spent and pasted secrets. Each signal names the
 * project tool it belongs in (`route`), so the room can file it there (Triage, a due date, a change request, the Vault…).
 *
 * The words are the author's, kept as a quote. `sure` marks a signal said plainly ("bug:", "@teresa can you", "blocked
 * on"), which the room may file by itself; anything less sure is only offered with one tap. A client's words can never
 * make a decision, and nothing here starts work: Triage still waits for a person's Accept.
 */

export const CHAT_SIGNAL_KINDS = [
  'ask', 'question', 'bug', 'blocker', 'outage', 'decision', 'promise', 'date', 'money', 'scope', 'asset', 'status', 'time', 'secret',
] as const;
export type ChatSignalKind = (typeof CHAT_SIGNAL_KINDS)[number];

/** What a note or Triage item is called: its kind, never its words. */
export const CHAT_KIND_LABEL: Record<string, string> = {
  ask: 'Ask', question: 'Question', bug: 'Bug', blocker: 'Blocker', outage: 'Outage', decision: 'Decision', promise: 'Promise', date: 'Date',
  money: 'Money', scope: 'Scope change', asset: 'Files needed', status: 'Status', time: 'Time', secret: 'Key in chat',
};
/**
 * The only title a note or a Triage item from chat gets: what kind it is, who said it (a member's name), who it is for,
 * and which message. No word of the message is ever saved, so nothing in it (a password in any language, a key in any
 * shape, a secret split over two messages) can reach a note, Triage, a task, Recap or a report. The message is the link.
 */
export function neutralTitle(kind: string, who: string | null, messageId: number | null, target?: string | null): string {
  const name = (s: string | null | undefined) => s ? strictMask(s.replace(/\s+/g, ' ').trim()).slice(0, 40) : null;
  const w = name(who), t = name(target);
  return `${CHAT_KIND_LABEL[kind] ?? 'Item'}${t ? ` for ${t}` : ''}${w ? ` from ${w}` : ''}${messageId !== null ? ` (message #${messageId})` : ''}`;
}

/** Where a signal goes. The room files `triage` and `reminder` by itself when sure; the rest are one tap for a person. */
export const CHAT_ROUTES = [
  'triage', 'reminder', 'due_date', 'change_request', 'quote', 'invoice', 'budget', 'vault', 'asset_request', 'project_update', 'time_entry', 'decision_log',
] as const;
export type ChatRoute = (typeof CHAT_ROUTES)[number];


export interface ChatSignal {
  kind: ChatSignalKind;
  route: ChatRoute;
  /** The sentence that said it, in the author's words: read in memory only, never saved (notes save neutralTitle). */
  title: string;
  /** Plainly said: the room may file it by itself. */
  sure: boolean;
  /** The person asked or owed (a mentioned handle, without @). */
  target?: string;
  /** YYYY-MM-DD the words point at ("by Friday", "Dec 20"). */
  dueDay?: string;
  /** An amount said with a currency, in cents. */
  amountCents?: number;
  /** Minutes, for time spent. */
  minutes?: number;
  /** For status: the health it reads as. */
  health?: 'on_track' | 'at_risk' | 'off_track';
  /** For a secret: what it looks like (a name for the Vault, e.g. OPENAI_API_KEY). Never the secret itself. */
  secretName?: string;
}


export interface ChatSignalInput {
  text: string;
  author: 'human' | 'ai';
  /** The author is a client seat (or an AI a client brought): their words never make decisions or team notes. */
  client?: boolean;
  /** Handles mentioned in the message (without @). */
  mentions?: readonly string[];
  /** Handles of the AIs in the project, so "@codex can you" is work for an AI and a question to a person is a question. */
  aiHandles?: readonly string[];
  /** This message answers a decision card: its question, for the decision's title. */
  answersDecision?: string | null;
  now: number;
  timeZone?: string;
}

const MAX_TITLE = 110;
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
function clip(s: string, n = MAX_TITLE): string {
  const t = flat(s);
  if ([...t].length <= n) return t;
  // Cut at a word: a part of a word (perhaps a key no rule knew) never survives the cut.
  const cut = [...t].slice(0, n - 1).join('');
  return `${(cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut).trimEnd()}…`;
}
const cap = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1) : s;

/** Secrets people paste by mistake: the same list the AI folder scans files with (folder.ts), one source for both. */
/** Read on use, not at load, so a bundle that never reads chat keeps none of the patterns. */
/** One credential found in a text: the credential itself (no `NAME=` prefix, no quotes; a split key joined, without its gaps), where it sits (the whole span, gaps included), and its Vault name. */
export interface FoundSecret { value: string; name: string; what: string; start: number; end: number; /** Masked to be safe, but too likely a plain word to raise a note or move to the Vault. */ weak?: boolean }

/** Characters that print as nothing: taken out before looking, so a key split by one is still found. */
const INVISIBLE = /^(?:[\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2028\u2029\u2800\u3164\uFE00-\uFE0F\uFFA0]|[\u{E0100}-\u{E01EF}])$/u;
/** Spaces that are not a plain space (no-break, thin, ideographic…): read as one. */
const ODD_SPACE = /^[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]$/;
/** Words that follow "password" in ordinary talk ("the password is wrong"), never a password themselves. */
const NOT_A_SECRET = /^(?:required|optional|missing|invalid|incorrect|correct|wrong|expired|reset|changed|updated|needed|protected|manager|field|null|undefined|none|empty|hidden|redacted|removed|example|placeholder|still|same|different|stored|saved|fine|good|weak|strong|long|short|there|here|that|this|your|mine|ours|also|just|only|being|sent|shared|set|in|on|the|not|now|too|and|for|from|with|what|again|below|above|attached|later|soon|yours|theirs|case|sensitive|blank|pasted|posted|leaked|exposed|typed|given|rotated|compromised|visible|public|private|known|forgotten|lost|locked|working|broken|right|ready|done|gone|deleted|revoked|encrypted|unknown|policy|policies|change|rules|requirements|strength|prompt|screen|page|form|box|login|protect|it|is|was|a|an|to|me|you|him|her|them|us|our|my|their|his|its|of|or|if|then|but|so|as|by|at|again|back|over|through|along|around|down|up|out|off|review|reviews|freeze|quality|style|base|block|blocks|editor|limit|limits|budget|count|usage|test|tests|check|checks|thing|things|point|points|part|parts|idea|ideas|word|words|issue|issues|question|questions)$/i;
/** A label maskSecrets left ("[GitHub token removed]"): never read as a value again. */
const LABEL_AT = /^\[[A-Za-z -]{1,40} removed\]/;
/** Words that say a value is a secret when it is named after them (strict) or sits right after them. */
const STRICT_NAME = /secret|token|passw|passphrase|passcode|pwd|pass|pw|api[_-]?key|apikey|access[_-]?key|private[_-]?key|creds?|credential/i;
/** A run that looks like a key: letters and digits mixed. */
const keyish = (v: string) => /[A-Za-z]/.test(v) && /[0-9]/.test(v);

/**
 * Every credential in a text, in order, never overlapping. Built to over-mask: a few ordinary words hidden is fine, one key
 * kept is not. A private key is its whole BEGIN…END block, or to the end of the text when the END line is missing; a link
 * with a password is the whole link; a value named or described as a secret (`SECRET_KEY_BASE=…`, `"api_key": "…"`,
 * `Authorization: Bearer …`, "my token is …", "password for staging is …") is the value; known key formats are found by
 * prefix; and as a backstop any long run of mixed letters and digits near a key word, or any long mixed-case one anywhere.
 * Invisible characters are looked through. `start`/`end` are positions in the text as given, so masking takes them out too.
 */
export function findSecrets(input: string): FoundSecret[] {
  // Positions in `text` (invisible characters taken out) map back to `input` through `at`.
  const at: number[] = [];
  let text = '';
  for (let i = 0; i < input.length;) {
    const ch = String.fromCodePoint(input.codePointAt(i)!);
    if (!INVISIBLE.test(ch)) {
      if (ODD_SPACE.test(ch)) { at.push(i); text += ' '; }
      // Look-alike letters and digits (full-width ｓｋ－, math bold 𝐬𝐤, circled ①…) read as plain ones (NFKC), so a key typed
      // in them is still a key.
      else if (ch.normalize('NFKC') !== ch && /^[\x21-\x7e]+$/.test(ch.normalize('NFKC'))) for (const k of ch.normalize('NFKC')) { at.push(i); text += k; }
      else for (let k = 0; k < ch.length; k++) { at.push(i + k); text += ch[k]; }
    }
    i += ch.length;
  }
  at.push(input.length);
  const found: FoundSecret[] = [];
  const free = (a: number, b: number) => found.every(f => b <= f.start || a >= f.end);
  // `end` differs from start + value.length only for a split key: its span covers the gaps, its value is the key alone.
  const add = (value: string, start: number, name: string, what: string, end = start + value.length) => {
    if (value && free(start, end)) found.push({ value, name, what, start, end });
  };
  for (const m of text.matchAll(/-----BEGIN ([A-Z ]*)PRIVATE KEY( BLOCK)?-----/g)) {
    const from = m.index!, endLine = `-----END ${m[1]}PRIVATE KEY${m[2] ?? ''}-----`;
    const close = text.indexOf(endLine, from + m[0].length);
    // No END line: everything after BEGIN may be key (quoted, one line, escaped \n), so all of it goes.
    add(text.slice(from, close >= 0 ? close + endLine.length : text.length), from, 'PRIVATE_KEY', 'a private key');
  }
  for (const [re, what, name] of SECRET_PATTERNS) {
    if (name === 'PRIVATE_KEY') continue;
    for (const m of text.matchAll(new RegExp(re.source, 'g'))) {
      // A link with a password is kept whole: scheme, user, password, host and path.
      const value = /_URL$/.test(name) && /@$/.test(m[0]) ? m[0] + (/^[^\s"'`<>)]*/.exec(text.slice(m.index! + m[0].length))?.[0] ?? '') : m[0];
      add(value, m.index!, name, what);
    }
  }
  for (const m of text.matchAll(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g)) add(m[0], m.index!, 'JWT_TOKEN', 'a sign-in token');
  // The secret half of an AWS key pair: 40 characters, beside an AKIA id.
  if (found.some(f => f.name === 'AWS_ACCESS_KEY_ID'))
    for (const m of text.matchAll(/(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g)) add(m[0], m.index!, 'AWS_SECRET_ACCESS_KEY', 'an AWS secret key');
  // Authorization headers, any case: the token after the scheme.
  for (const m of text.matchAll(/\b(?:Authorization\s*["']?\s*[:=]\s*["']?\s*)?(Bearer|Basic|Token|Bot|Digest)\s+([A-Za-z0-9._~+/:-]{8,}=*)/gi)) {
    if (!/^Authorization/i.test(m[0]) && m[1]!.toLowerCase() !== 'bearer') continue;
    add(m[2]!, m.index! + m[0].length - m[2]!.length, 'AUTH_TOKEN', 'a sign-in token');
  }
  const byName = new Set<FoundSecret>();
  // A quoted value is kept exactly as quoted ("CorrectHorse!" keeps its "!"); a bare one loses trailing sentence punctuation.
  const named = (name: string, raw: string, start: number, what: string, strict: boolean, quoted = false, rename = false) => {
    if (LABEL_AT.test(text.slice(start))) return;
    const value = quoted ? raw : raw.replace(/[.,;)\]}]+$/, '');
    if (!value) return;
    if (value.includes('••••') || NOT_A_SECRET.test(value)) return; // a word, not a secret
    const odd = /[^A-Za-z]/.test(value);
    if (strict ? value.length < (odd ? 3 : 6) : value.length < 8 || (!odd && value.length < 16)) return;
    const known = found.find(f => start < f.end && start + value.length > f.start);
    if (known) { if (rename && known.start === start && !byName.has(known) && known.name !== 'PRIVATE_KEY' && !/_URL$/.test(known.name)) known.name = name; return; }
    add(value, start, name, what);
    const added = found.find(f => f.start === start);
    if (added) byName.add(added);
  };
  const vaultName = (s: string) => s.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 58) || 'SECRET';
  // name = value, "name": "value", X-Api-Key: value, ?key=value, AccountKey=value: the value alone, under that name.
  for (const m of text.matchAll(/(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*?(?:secret|token|passw\w*|passphrase|passcode|pwd|pass|pw|api[_-]?key|apikey|access[_-]?key|private[_-]?key|key|creds?|credentials?|auth\w*|signature|sig)[A-Za-z0-9_.-]*?)["']?\s*[:=]\s*(?:"([^"\n]+)"?|'([^'\n]+)'?|`([^`\n]+)`?|([^\s"'`<>&;]+))/gi)) {
    const value = m[2] ?? m[3] ?? m[4] ?? m[5]!, quoted = m[5] === undefined;
    named(vaultName(m[1]!), value, m.index! + m[0].lastIndexOf(value), 'a secret', STRICT_NAME.test(m[1]!), quoted, /^[A-Z][A-Z0-9_]*$/.test(m[1]!));
    // (A known key keeps its own name unless it was given an env-style one: GITHUB_TOKEN=ghp_… yes, "keys: ghp_…" no.)
  }
  // "my token is X", "the api key is X", "password for staging is X", "pwd was X"; a quoted value is taken whole.
  for (const m of text.matchAll(/\b(password|passcode|passphrase|passwd|pwd|pass|pw|token|api[ _-]?key|apikey|secret|creds|credentials|login|key)\b(?:\s+(?:for|to|on|of|at|in)\s+(?:the\s+)?[\w.@-]+){0,2}\s*(?:\s(?:is|was|are|will be|should be)\b|[:=-])\s*:?\s*(?:"([^"\n]+)"?|'([^'\n]+)'?|“([^”\n]+)”?|`([^`\n]+)`?|([^\s"'`<>]+))/gi)) {
    const word = m[1]!.toLowerCase(), pw = /^pass|^pw/.test(word);
    let value = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6]!;
    const quoted = m[6] === undefined;
    // An unquoted passphrase is words: the rest of the sentence.
    if (!quoted && word === 'passphrase') value = /^[^\n.;!?]*/.exec(text.slice(m.index! + m[0].length - value.length))![0].trimEnd();
    const start = quoted ? m.index! + m[0].lastIndexOf(value) : m.index! + m[0].length - m[6]!.length;
    named(pw ? 'PASSWORD' : vaultName(word), value, start, pw ? 'a password' : 'a secret', !/^(?:key|login)$/.test(word), quoted || word === 'passphrase');
  }
  // A bare value right after the word ("password X12", "password hunter!", "--password X12", "pin 4821", "the key 9f8e…"):
  // whatever its shape. After a word that is plainly about a secret it counts as found; after an everyday word (key, code,
  // pass, token, secret) a letters-only value is still masked, but too likely an ordinary word to make a note of.
  for (const m of text.matchAll(/(?:\B--?|\b)(app[ -]?password|password|passwd|passcode|passphrase|pwd|pw|pin|otp|2fa|cvv|cvc|pass|token|secret|api[ _-]?key|apikey|key|code)\s+["'`]?([^\s"'`<>]+)/gi)) {
    const value = m[2]!.replace(/[.,;)\]}]+$/, ''), word = m[1]!.toLowerCase().replace(/[ -]/g, ''), pw = /^(?:apppassword|pass|pw)/.test(word);
    if (!value || NOT_A_SECRET.test(value) || value.includes('••••') || LABEL_AT.test(text.slice(m.index! + m[0].length - m[2]!.length))) continue;
    const plain = /^(?:apppassword|password|passwd|passcode|passphrase|pwd|pw|pin|otp|2fa|cvv|cvc)$/.test(word);
    const letters = /^[A-Za-z]+$/.test(value), digits = /^\d+$/.test(value);
    if (digits && (value.length < 4 || value.length > 10) && !plain) continue;
    if (value.length < 3 || (word === 'code' || word === 'key') && digits && value.length < 4) continue;
    const at0 = m.index! + m[0].length - m[2]!.length;
    if (found.some(f => at0 < f.end && at0 + value.length > f.start)) continue;
    add(value, at0, pw ? 'PASSWORD' : plain ? word.toUpperCase() : vaultName(word), pw ? 'a password' : plain ? 'a code' : 'a secret');
    if ((letters && !plain) || (digits && (word === 'code' || word === 'key'))) found.find(f => f.start === at0)!.weak = true;
  }
  // A Google app password: four groups of four letters, near "password".
  for (const m of text.matchAll(/\bpass(?:word|code)?\b[^\n]{0,40}?\b([a-z]{4}[ -][a-z]{4}[ -][a-z]{4}[ -][a-z]{4})\b/gi)) {
    const v = m[1]!, at0 = m.index! + m[0].length - v.length;
    for (let i = found.length - 1; i >= 0; i--) if (found[i]!.start >= at0 && found[i]!.end <= at0 + v.length) found.splice(i, 1);
    add(v, at0, 'APP_PASSWORD', 'a password');
  }
  // Digits-only codes: PIN, passcode, one-time and verification codes, CVV.
  for (const m of text.matchAll(/\b(?:pin|passcode|otp|one[ -]time (?:code|password)|verification code|security code|auth(?:entication)? code|2fa(?: code)?|mfa(?: code)?|cvv|cvc|code)\b[^\n\d]{0,12}?(\d[\d -]{2,12}\d)\b/gi)) {
    const v = m[1]!, digits = v.replace(/\D/g, '');
    if (digits.length < 4 || digits.length > 10) continue;
    add(v, m.index! + m[0].length - v.length, 'CODE', 'a code');
  }
  // A seed, recovery or mnemonic phrase: the rest of the line.
  for (const m of text.matchAll(/\b(?:seed|recovery|mnemonic|backup|secret)\s+(?:phrase|words?)\b\s*(?:is|are|was|:|=|-)?\s*([^\n]+)/gi)) {
    const v = m[1]!.trimEnd();
    if (v.length < 3) continue;
    const at0 = m.index! + m[0].length - m[1]!.length;
    for (let i = found.length - 1; i >= 0; i--) if (found[i]!.start >= at0 && found[i]!.end <= at0 + v.length) found.splice(i, 1);
    add(v, at0, 'RECOVERY_PHRASE', 'a recovery phrase');
  }
  // Card numbers: 13 to 19 digits (spaces or dashes between groups) that pass the Luhn check.
  for (const m of text.matchAll(/(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g)) {
    const d = m[0].replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9; } sum += x; }
    if (sum % 10 === 0) add(m[0], m.index!, 'CARD_NUMBER', 'a card number');
  }
  // mysql -pX12, "admin / X12", root/X12.
  for (const m of text.matchAll(/\b(?:mysql\w*|mariadb\w*)\b[^\n]*?\s-p(?!\s)([^\s"'`<>]+)/gi)) named('MYSQL_PASSWORD', m[1]!, m.index! + m[0].length - m[1]!.length, 'a password', true);
  for (const m of text.matchAll(/\b(?:admin|root|user(?:name)?|login|email)\s*\/\s*([^\s"'`<>]+)/gi)) {
    if (/[^A-Za-z]/.test(m[1]!)) named('PASSWORD', m[1]!, m.index! + m[0].length - m[1]!.length, 'a password', true);
  }
  // <input type="password" value="X12">, or an input named like a secret.
  for (const tag of text.matchAll(/<input\b[^>]*>/gi)) {
    if (!/\btype\s*=\s*["']?password\b/i.test(tag[0]) && !/\b(?:name|id)\s*=\s*["']?[\w-]*(?:secret|token|pass|pwd|api[_-]?key)/i.test(tag[0])) continue;
    const v = /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag[0]);
    const value = v?.[1] ?? v?.[2] ?? v?.[3];
    if (value) add(value, tag.index! + v!.index + v![0].length - value.length - (v![3] === undefined ? 1 : 0), 'PASSWORD', 'a password');
  }
  // A known key split by spaces or line breaks (pasted from a wrapped terminal or email): up to four more runs, joined, when
  // that makes it (more of) the key. A key that is already whole only goes on across a line break.
  const PREFIX = /(?<![A-Za-z0-9_-])(?:gh[pousr]_|github_pat_|sk-ant-|sk-or-v1-|sk-proj-|sk-|[sr]k_(?:live|test)_|whsec_|xox[abeprs]-|xapp-|AIza|glpat-|hf_|npm_|byai_|dop_v1_|shp(?:at|ss|ca|pa)_|SG\.|re_|AKIA|key-)[A-Za-z0-9_.-]*/g;
  const startsOwnKey = new RegExp(`^(?:${PREFIX.source.replace('(?<![A-Za-z0-9_-])', '')})`);
  const startsKey = (v: string) => SECRET_PATTERNS.reduce((best, [re]) => Math.max(best, new RegExp(`^(?:${re.source})`).exec(v)?.[0].length ?? 0), 0);
  for (const p of text.matchAll(PREFIX)) {
    let joined = p[0], end = p.index! + p[0].length;
    const whole = SECRET_PATTERNS.some(([re]) => new RegExp(`^(?:${re.source})$`).test(joined));
    for (let k = 0; k < 4; k++) {
      const gap = /^[ \t]?(\r?\n)?[ \t]?(?=[A-Za-z0-9_.-])/.exec(text.slice(end));
      if (!gap || !gap[0]) break;
      const part = /^[A-Za-z0-9_.-]+/.exec(text.slice(end + gap[0].length))![0];
      if (!/[0-9]/.test(part) && !(part.length >= 16 && /[a-z]/.test(part) && /[A-Z]/.test(part))) break;
      // The next run is a key of its own (two keys on back-to-back lines): never glued onto this one.
      if (startsOwnKey.test(part)) break;
      if (whole && !gap[1]) break;
      if (whole && startsKey(joined + part) <= startsKey(joined)) break;
      joined += part;
      end += gap[0].length + part.length;
      if (startsKey(joined) && startsKey(joined) === joined.length && whole) break;
    }
    if (end === p.index! + p[0].length || !startsKey(joined) && joined.length < 24) continue;
    // The split key replaces what was found of it.
    for (let i = found.length - 1; i >= 0; i--) if (found[i]!.start < end && found[i]!.end > p.index!) found.splice(i, 1);
    add(joined, p.index!, SECRET_PATTERNS.find(([re]) => new RegExp(`^(?:${re.source})`).test(joined))?.[2] ?? 'SECRET', 'a split key', end);
  }
  // Links: a token as the whole user part (https://TOKEN@host), and long tokens in a hook or key path (webhooks/…/TOKEN).
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s:@/]{6,}@[^\s"'`<>)]*/gi)) add(m[0], m.index!, 'SERVICE_URL', 'a password in a link');
  for (const l of text.matchAll(/\bhttps?:\/\/[^\s"'`<>)]+/gi)) {
    if (!/\/(?:hooks?|webhooks?|services|triggers|tokens?|keys?|secrets?|api[_-]?keys?|signed)\//i.test(l[0])) continue;
    for (const seg of l[0].matchAll(/[A-Za-z0-9_-]{16,}/g)) if (keyish(seg[0]) || seg[0].length >= 24) add(seg[0], l.index! + seg.index!, 'WEBHOOK_TOKEN', 'a link token');
  }
  // Command lines: curl -u user:pw, sshpass -p pw, redis-cli -a pw, mongosh -p pw.
  for (const m of text.matchAll(/\b(?:curl\b[^\n]*?\s(?:-u|--user)[\s=]+|sshpass\s+-p\s*|redis-cli\b[^\n]*?\s-a\s+|mongo(?:sh)?\b[^\n]*?\s(?:-p|--password)[\s=]+)["']?([^\s"']+)/gi))
    add(m[1]!, m.index! + m[0].length - m[1]!.length, 'PASSWORD', 'a password');
  // Markdown tables: a | password | X | row, or a column headed password, token, secret or key.
  const rows = text.split('\n');
  let col: number[] = [], offset = 0;
  for (const line of rows) {
    if (/^\s*\|/.test(line)) {
      const cells = line.split('|');
      const isKey = (c: string) => /^\s*(?:passwords?|passwd|pwd|pass|tokens?|secrets?|api[ _-]?keys?|keys?|credentials?|creds)\s*$/i.test(c);
      if (cells.some(isKey) && !col.length && !cells.slice(1).some(c => /[0-9]/.test(c) && !isKey(c) && cells.length <= 3)) col = cells.map((c, i) => isKey(c) ? i : -1).filter(i => i >= 0);
      let at = offset;
      for (const [i, c] of cells.entries()) {
        const v = c.trim();
        if (v && !/^:?-{3,}:?$/.test(v) && (col.includes(i) && !isKey(c) || isKey(cells[i - 1] ?? '') && i === cells.length - 2)) add(v, at + c.indexOf(v), 'PASSWORD', 'a password');
        at += c.length + 1;
      }
    } else col = [];
    offset += line.length + 1;
  }
  // Backstop 1: a long mixed run of letters and digits within a few words of a key word, either side.
  const RUN = /[A-Za-z0-9_+/=.~-]{20,}/g;
  for (const w of text.matchAll(/\b(?:keys?|secrets?|tokens?|pass\w*|pwd|pw|auth\w*|creds?|credentials?|bearer|api)\b/gi)) {
    const lo = Math.max(0, w.index! - 60), hi = Math.min(text.length, w.index! + w[0].length + 80);
    for (const r of text.slice(lo, hi).matchAll(RUN)) {
      // The whole run, even where the window cut it.
      let s0 = lo + r.index!, e0 = s0 + r[0].length;
      while (s0 > 0 && /[A-Za-z0-9_+/=.~-]/.test(text[s0 - 1]!)) s0--;
      while (e0 < text.length && /[A-Za-z0-9_+/=.~-]/.test(text[e0]!)) e0++;
      const v = text.slice(s0, e0).replace(/[.]+$/, '');
      if (keyish(v) && !/^https?/i.test(v)) add(v, s0, 'SECRET', 'a secret');
    }
  }
  // Backstop 2: a prefixed key of a kind not listed (abc_live_…, xyz-…), or any long mixed-case run with digits, anywhere.
  // Links are left whole (a doc or design id is not a key; tokens in a query are found by name above).
  const links = [...text.matchAll(/\bhttps?:\/\/\S+/gi)].map(l => [l.index!, l.index! + l[0].length] as const);
  for (const m of text.matchAll(/(?<![A-Za-z0-9_+/=-])(?:[a-z]{2,8}[_-](?:[a-z0-9]{1,8}[_-])?[A-Za-z0-9]{20,}|[A-Za-z0-9_+/=-]{32,})(?![A-Za-z0-9_+/=-])/g)) {
    const v = m[0];
    if (links.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    if (/[0-9]/.test(v) && (/[A-Z]/.test(v) && /[a-z]/.test(v) || /^[a-z]{2,8}[_-]/.test(v) && keyish(v.slice(v.search(/[_-]/))))) add(v, m.index!, 'SECRET', 'a secret');
  }
  // Back to positions in the input; the end takes the whole last character (a surrogate pair, a ligature read as two).
  // A named value (a password, a passphrase) is saved as typed: the look-alike reading is for finding it only, and a
  // password changed by it ("Summer①!2026" read as "Summer1!2026") would not work.
  return found.sort((a, b) => a.start - b.start).map(f => {
    const start = at[f.start]!, last = at[f.end - 1]!, end = last + String.fromCodePoint(input.codePointAt(last)!).length;
    return { ...f, start, end, ...(byName.has(f) ? { value: input.slice(start, end) } : {}) };
  });
}

/** Words that mix letters with digits or symbols yet are plainly not keys. Letters-only parts must be lowercase. */
const SAFE_WORD = [
  /^(?:[a-z]+|[A-Z][a-z]+)(?:['’-](?:[a-z]+|[A-Z][a-z]+))?$/, // follow-up, sign-in, don't (two parts at most)
  /^v?\d+(?:\.\d+){1,3}(?:-[a-z]+\.?\d*)?$/, // 1.2.3, v2.10.0-beta.1
  /^[0-9a-f]{7,9}$/, // a short commit
  /^#\d+$/, // #505
  /^(?:[a-z][a-z-]*\.)+(?:com|net|org|io|dev|app|co|ai|tech|tv|me|us|uk|de|ca|au|edu|gov|sh|so|xyz|site|cloud|page|link|gg)$/, // a host
  /^\/?[a-z][a-z-]*(?:\/[a-z][a-z-]*)*\/?$/, // /admin/bugs
  /^[a-z][a-z_-]*\.[a-z]{1,5}$/, // landing.css
  /^[a-z0-9_.-]+\/[a-z0-9_.-]+#\d+$/, // acme/app#12
];
/** @handles and emails are kept unless the name part itself looks like a key (16+ characters mixing cases and digits). */
const safeName = (w: string): boolean => {
  const m = /^@([\w.-]+)$/.exec(w) ?? /^([\w.+-]+)@[a-z-]+(?:\.[a-z-]+)+$/.exec(w);
  if (!m) return false;
  const name = m[1]!;
  return !(name.length >= 12 && /[0-9]/.test(name) && /[A-Za-z]/.test(name) && (/[A-Z]/.test(name) && /[a-z]/.test(name) || name.length >= 16));
};
/**
 * The last pass on anything saved from chat (note titles, summaries, report lines, Triage items). maskSecrets first, then
 * every word that mixes letters with digits or symbols and could be a key is hidden: 8+ characters, or 6+ that mix cases
 * or symbols with digits. Plain versions, short commits, short hyphenated words, handles, emails, hosts, paths and file
 * names stay. Hides a few harmless words (iPhone15) by design: it is what stands between an unknown key format and a
 * saved record. Labels a mask left ("[GitHub token removed]") are never cut into.
 */
/** Longer text is cut (whole words) before the masking pass reads it, so every pass stays fast on any input. */
export const STRICT_MAX_CHARS = 20_000;
/** A run without spaces this long is no word anyone reads: it is taken out whole (a key, a blob, a pasted dump). */
const LONG_RUN = /\S{257,}/g;
const capText = (s: string) => s.length > STRICT_MAX_CHARS ? `${s.slice(0, STRICT_MAX_CHARS).replace(/\S+$/, '')} [rest removed]` : s;
export function strictMask(input: string): string {
  // Look-alikes folded (NFKC) and characters that print as nothing taken out first, so neither hides a key from the pass.
  // Then anything named as a secret (any language, any length, to the end of its line or cell), secrets in a link's
  // query, recovery phrases and the tail of a split key: masked here, never read by findSecrets (the Vault takes exact keys).
  // Line and paragraph separators are line breaks (taken out, they would glue a name to its value).
  // The length cut and the long-run cut come after folding and stripping (a folded character can be several, and an
  // invisible one could break up a run), so every pass reads at most STRICT_MAX_CHARS with no run past 256.
  const raw = capText([...capText(input).normalize('NFKC').replace(/[\u2028\u2029\u0085]/g, '\n')].filter(ch => !INVISIBLE.test(ch)).join('')).replace(LONG_RUN, '[long value removed]');
  const plain = labelPass(splitTails(maskSecrets(labelPass(splitTails(raw)))));
  return plain.split(/(\[[A-Za-z -]{1,40} removed\])/).map((part, i) => i % 2 ? part : part.replace(/\S{6,}/g, w => {
    // A link with no password in it keeps its host and plain path; each part of it that could be a key goes on its own.
    const link = /^(\(?)(https?:\/\/[^\s@]+?)([).,;:]*)$/.exec(w);
    if (link) return link[1] + link[2]!.split(/([/?&=#.:])/).map((seg, k) => k % 2 || seg.length < 6 || strictWord(seg) === seg ? seg : '[value removed]').join('') + link[3];
    return strictWord(w);
  })).join('');
}
/** Letters that print like Latin ones (Cyrillic, Greek, Armenian, IPA, small capitals), folded only to read a label. */
const LOOK_ALIKE: Record<string, string> = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's', ј: 'j', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', һ: 'h', ԍ: 'g', к: 'k', т: 't', м: 'm', н: 'h', в: 'b', А: 'A', Е: 'E', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', К: 'K', М: 'M', Н: 'H', В: 'B', І: 'I', Ѕ: 'S', α: 'a', ο: 'o', ρ: 'p', ν: 'v', τ: 't', κ: 'k', ι: 'i', υ: 'u', ε: 'e', Α: 'A', Β: 'B', Ε: 'E', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Χ: 'X', Υ: 'Y', Ζ: 'Z', Η: 'H',
  օ: 'o', ս: 'u', ց: 'g', ո: 'n', հ: 'h', ɑ: 'a', ɡ: 'g', ɩ: 'i', ı: 'i', ȷ: 'j', ɾ: 'r', ʂ: 's', ꜱ: 's', ᴘ: 'p', ᴀ: 'a', ᴡ: 'w', ᴏ: 'o', ʀ: 'r', ᴅ: 'd', ᴛ: 't', ᴋ: 'k', ᴇ: 'e', ɴ: 'n', ʏ: 'y', ᴄ: 'c', ᴜ: 'u', ᴠ: 'v', ʜ: 'h', ɪ: 'i', ʟ: 'l', ᴍ: 'm', ʙ: 'b', ɢ: 'g', ꜰ: 'f', ǫ: 'q', ᴢ: 'z', ꞯ: 'q', ʃ: 's', ꝑ: 'p' };
/** Common words no BIP39 recovery word is (checked against the list in tests): a run of plain words with none may be one. */
const NOT_SEED = /^(?:the|and|for|with|are|was|but|not|from|our|your|its|than|which|their|would|should|could|been|were|has|had|his|her|she|him|them|these|those|does|did|get|got|out|some|here|how|why|who|may|most|is|to|of|in|on|at|it|be|we|as|an|or|if|by|my|me|so|do|no|up)$/;
/** Connector words between a name and its value, in the languages secretWord knows ("das Passwort lautet x", "密码是 x"). */
const CONNECT = String.raw`(?:is|was|are|will be|should be|ist|lautet|lauten|war|es|era|est|était|è|é|era|er|var|är|on|oli|jest|je|to|это|был|была|je|bylo|olarak|=|هي|هو|הוא|היא|là|adalah|คือ)`;
/** Particles written straight after a CJK name (は, 是, 는): the value follows them. */
const CJK_CONNECT = String.raw`(?:是|为|為|は|が|を|：|는|은|이|가|:)`;
const NOT_CJK = String.raw`(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}])`;
const EXTRA_NAME = String.raw`(?<![\p{L}])(?:pass|pwd|pw|key|keys|(?:refresh|access|auth|id|api|session)?[_ -]?to?ke?n?s?|jwts?|client[_ -]?secret|private[_ -]?key|access[_ -]?key|auth|authorization|sig|signature|session|cookie|bearer)(?![\p{L}])`;
const STRICT_LABEL = String.raw`(?:pass(?:w(?:or)?d|phrase|code)?s?|pwd|pw|passwd|secrets?|(?:refresh|access|auth|id|api|session)?[_ -]?to?ke?n?s?|jwts?|api ?keys?|bearer)`;
let namedRe: RegExp | null = null, bareRe: RegExp | null = null, seedRe: RegExp | null = null, nameCellRe: RegExp | null = null;
/**
 * A name, the rest of its word (Passwort, κωδικός, şifrem), emphasis (**Password**), up to three qualifier words or a
 * "(…)", then any punctuation or symbol (":", "→", "--", ";") or a connector word: the value runs to the end of its line.
 */
const namedSecret = (): RegExp => namedRe ??= new RegExp(String.raw`(?:${secretWord().source}|${EXTRA_NAME})(?:${NOT_CJK}[\p{L}\p{M}])*[*_~\x60"'\])]*(?:\s*\([^)\n]{0,40}\)|[ \t]+(?!${CONNECT}(?![\p{L}]))[\p{L}\p{N}_.@-]{1,24}){0,3}[*_~\x60"'\])]*(?:[ \t]*(?:(?!\[)[\p{P}\p{S}])+|[ \t]*${CJK_CONNECT}|[ \t]+${CONNECT}(?![\p{L}]))[ \t]*`, 'giu');
/** A strict name with no separator ("пароль x", "contraseña x", "password x"): the next word only. */
const bareSecret = (): RegExp => bareRe ??= new RegExp(String.raw`(?:${STRICT_LABEL}|contrase(?:ñ|n)as?|senhas?|kennw(?:ö|o)rt|passw(?:ö|o)rt|wachtwoord|has(?:ł|l)o|heslo|пароль|пароля|(?:ş|s)ifre|salasana|l(?:ö|o)senord|passord)(?:${NOT_CJK}[\p{L}\p{M}])*[ \t]+([^\s|]+)`, 'giu');
/** "mnemonic abandon …", "wallet words: …", "seed phrase …": the rest of the line, separator or not. */
const seedLabel = (): RegExp => seedRe ??= /(?<![\p{L}])(?:mnemonic|(?:seed|wallet|recovery|backup|secret)\s+(?:phrase|words?|sentence)|\d{1,2}\s+(?:secret\s+|seed\s+|recovery\s+|backup\s+)?words)(?![\p{L}])\s*(?:[:=-]|is|are)?\s*/giu;
/** A table cell that names a secret (a header, or the name half of a key | value row). */
const nameCell = (): RegExp => nameCellRe ??= new RegExp(String.raw`^\s*[*_~\x60]*(?:${secretWord().source}|${EXTRA_NAME})(?:${NOT_CJK}[\p{L}\p{M}])*[*_~\x60]*\s*:?\s*$`, 'iu');

/**
 * Text read for labels: marks dropped, look-alikes folded, letters typed apart ("p a s s w o r d", "p/a/s/s") joined and
 * camelCase split ("adminPass" reads "admin Pass"); `at` maps each probe character back to the text.
 */
function labelProbe(text: string): { s: string; at: number[] } {
  const chars: string[] = [], from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\p{M}/u.test(ch)) continue;
    const base = /[À-ɏ]/.test(ch) ? ch.normalize('NFD').replace(/\p{M}+/gu, '') : ch;
    chars.push(LOOK_ALIKE[base] ?? base); from.push(i);
  }
  const folded = chars.join('');
  const drop = new Set<number>();
  for (const m of folded.matchAll(/(?<![\p{L}\p{N}])\p{L}(?:[\s\p{P}\p{S}]{1,3}\p{L}){3,}(?![\p{L}\p{N}])/gu)) {
    for (let k = m.index! + 1; k < m.index! + m[0].length; k++) if (!/\p{L}/u.test(folded[k]!)) drop.add(k);
  }
  let s = '';
  const at: number[] = [];
  for (let k = 0; k < folded.length; k++) {
    if (drop.has(k)) continue;
    if (k > 0 && /\p{Ll}/u.test(folded[k - 1]!) && /\p{Lu}/u.test(folded[k]!) && !drop.has(k - 1)) { s += ' '; at.push(from[k]!); }
    s += folded[k]!; at.push(from[k]!);
  }
  at.push(text.length);
  return { s, at };
}

/** A known key prefix, then its run: distinctive prefixes need no digit, "sk-" and "SG." do. */
const SPLIT_HEAD = /(?<![A-Za-z0-9_-])(?:(?:gh[pousr]_|github_pat_|sk-ant-|sk-or-v1-|sk-proj-|[sr]k_(?:live|test)_|whsec_|xox[abeprs]-|xapp-|AIza|glpat-|hf_|npm_|byai_|dop_v1_|shp(?:at|ss|ca|pa)_|AKIA|pypi-|ya29\.|dckr_pat_)[A-Za-z0-9_.-]{8,}|(?:sk-|SG\.)(?=[A-Za-z0-9_.-]*\d)[A-Za-z0-9_.-]{8,}|\[[A-Za-z -]{0,40}(?:key|token|secret)[A-Za-z -]{0,20} removed\])/g;
/** Between the parts of a split key: a space, a dash or quote, a quote marker, one blank line or an indent. */
const SPLIT_GAP = /^(?:[ \t"'>-]{1,4}|[ \t"'>]*\r?\n(?:[ \t>]*\r?\n)?[ \t"'>-]{0,6})(?=[A-Za-z0-9_.+/=-])/;
const TAIL_STOP = /^(?:and|or|is|was|are|for|to|in|on|at|the|with|from|then|but|as|if|so|it|we|you|i|a|an|of|by|my|our|your|its|this|that|here|there|please|thanks|thank|use|see|rotate|revoke|now|today|which|who|when|where)$/i;
/** A prefixed key (or a mask a key left) with every run after it, whatever the run's shape, until a plain word or a link. */
function splitTails(text: string): string {
  const out: string[] = [];
  let last = 0;
  for (const m of text.matchAll(SPLIT_HEAD)) {
    if (m.index! < last) continue;
    let end = m.index! + m[0].length, tails = 0;
    for (; tails < 6; tails++) {
      const gap = SPLIT_GAP.exec(text.slice(end, end + 16));
      if (!gap) break;
      const run = /^[A-Za-z0-9_.+/=-]+/.exec(text.slice(end + gap[0].length, end + gap[0].length + 4096))![0];
      if (TAIL_STOP.test(run) || NOT_A_SECRET.test(run) || /^https?/i.test(run) || /^[a-z]{3,}$/.test(run) && run.length > 12) break;
      end += gap[0].length + run.length;
    }
    if (!tails) continue;
    out.push(text.slice(last, m.index!), '[key removed]');
    last = end;
  }
  return last ? out.join('') + text.slice(last) : text;
}
/** URL query names that carry a secret: any value under them goes, whatever its length. */
const SECRET_PARAM = /pass|pwd|^pw$|token|secret|key|sig|auth|cred|session|otp|code|hash|ticket/i;
const decodeName = (n: string): string => { try { return decodeURIComponent(n); } catch { return n; } };

/** The labelled-secret pass of strictMask (masking only: over-reaches by design, so it is never used to find a key). Linear. */
function labelPass(text: string): string {
  const cut: [number, number][] = [];
  const n = text.length;
  // Where each line ends, and where the last "|" or tab before a point on its line is: one pass, read in O(1).
  const lineEnd = new Int32Array(n + 1), cellStart = new Int32Array(n + 1);
  for (let i = n, e = n; i >= 0; i--) { if (text[i] === '\n') e = i; lineEnd[i] = e; }
  for (let i = 0, c = -1; i <= n; i++) { cellStart[i] = c; const ch = text[i]; if (ch === '\n') c = -1; else if (ch === '|' || ch === '\t') c = i; }
  const valueEnd = (from: number): number => {
    let end = lineEnd[from]!;
    if (cellStart[from]! >= 0) { const bar = /[|\t]/.exec(text.slice(from, end)); if (bar) end = from + bar.index; }
    return end;
  };
  const take = (from: number, end: number, allowNext: boolean) => {
    let start = from;
    const v = text.slice(start, end).trim();
    // "password:" closing its line, or a YAML block ("password: |", ">-"): the value is the next line, or the indented block.
    if ((!v && allowNext || /^[|>][-+]?\d*$/.test(v)) && end < n) {
      start = end + 1;
      end = lineEnd[start]!;
      while (end < n && /^[ \t]+\S/.test(text.slice(end + 1, end + 3)) && /^[ \t]/.test(text.slice(start, start + 1))) end = lineEnd[end + 1]!;
    }
    if (text.slice(start, end).trim()) cut.push([start, end]);
  };
  const probe = labelProbe(text), same = { s: text, at: Array.from({ length: n + 1 }, (_, i) => i) };
  for (const { s, at } of [same, probe]) {
    for (const re of [namedSecret(), seedLabel()]) for (const m of s.matchAll(re)) {
      const from = at[m.index! + m[0].length] ?? n;
      // In a link query the value ends at the next parameter.
      if (/[?&;#]/.test(text[at[m.index!]! - 1] ?? '')) { const stop = /[&#\s"'<>|]/.exec(text.slice(from, lineEnd[from])); cut.push([from, stop ? from + stop.index : lineEnd[from]!]); continue; }
      take(from, valueEnd(from), /[:=：]\s*$/.test(m[0]));
    }
    for (const m of s.matchAll(bareSecret())) {
      const v = m[1]!.replace(/[.,;)\]}]+$/, '');
      if (!/[\p{L}\p{N}]/u.test(v) || NOT_A_SECRET.test(v) || /^\[/.test(v)) continue;
      const a = at[m.index! + m[0].length - m[1]!.length]!;
      cut.push([a, a + text.slice(a).search(/[\s|]|$/)]);
    }
  }
  // Tables, TSV and key | value rows: a column under a secret-named header, and the cell right of a secret-named cell.
  let col: number[] = [], offset = 0;
  for (const line of text.split('\n')) {
    if (/^[\s+\-=|:]+$/.test(line) && /[-=]/.test(line)) { /* a rule line (|---|, +----+): the table goes on */ }
    else if (/[|\t]/.test(line)) {
      {
        const cells = line.split(/[|\t]/);
        const named = cells.map(c => nameCell().test(labelProbe(c).s));
        if (named.some(Boolean)) col = named.map((x, i) => x ? i : -1).filter(i => i >= 0);
        let pos = offset;
        for (const [i, c] of cells.entries()) {
          if (c.trim() && !named[i] && (col.includes(i) || named[i - 1])) cut.push([pos, pos + c.length]);
          pos += c.length + 1;
        }
      }
    } else if (line.trim()) col = [];
    offset += line.length + 1;
  }
  // Link queries: ?password=x, &token=x, #access_token=x, p%61ssword=x.
  for (const m of text.matchAll(/[?&;#]([A-Za-z0-9_.%[\]-]+)=(\[[A-Za-z -]{1,40} removed\]|[^&#\s"'<>|]+)/g))
    if (SECRET_PARAM.test(decodeName(m[1]!))) cut.push([m.index! + m[0].length - m[2]!.length, m.index! + m[0].length]);
  // Sign-in headers and command lines at any length: Authorization: Bearer x, mysql -pX.
  for (const m of text.matchAll(/\bauthorization\s*["']?\s*[:=]\s*["']?\s*(?:(?:bearer|basic|token|digest|bot)\s+)?([^\s"',;]+)/gi)) cut.push([m.index! + m[0].length - m[1]!.length, m.index! + m[0].length]);
  for (const m of text.matchAll(/\b(?:mysql\w*|mariadb\w*)\b[^\n]*?\s-p(?!\s)([^\s"'`<>]+)/gi)) cut.push([m.index! + m[0].length - m[1]!.length, m.index! + m[0].length]);
  // A recovery phrase with no label: 12 or more plain words in a row (any case), none a common word no recovery word is.
  const words = [...text.matchAll(/[A-Za-z]+/g)];
  for (let i = 0; i < words.length;) {
    let j = i;
    while (j < words.length && /^[a-z]{3,8}$/.test(words[j]![0].toLowerCase()) && !NOT_SEED.test(words[j]![0].toLowerCase())
      && (j === i || /^(?:[\s,;_./|-]|\d{1,2}[.):])+$/.test(text.slice(words[j - 1]!.index! + words[j - 1]![0].length, words[j]!.index!)))) j++;
    if (j - i >= 12) cut.push([words[i]!.index!, words[j - 1]!.index! + words[j - 1]![0].length]);
    i = Math.max(j, i + 1);
  }
  if (!cut.length) return text;
  // Joined and masked in one forward pass.
  cut.sort((a, b) => a[0] - b[0]);
  const parts: string[] = [];
  let pos = 0;
  for (let k = 0; k < cut.length;) {
    let [a, b] = cut[k]!;
    for (k++; k < cut.length && cut[k]![0] <= b; k++) b = Math.max(b, cut[k]![1]);
    a = Math.max(a, pos);
    const seg = text.slice(a, b), lead = /^\s*/.exec(seg)![0].length, trail = /\s*$/.exec(seg)![0].length;
    if (lead >= seg.length) continue;
    parts.push(text.slice(pos, a + lead), '[value removed]');
    pos = b - trail;
  }
  return parts.join('') + text.slice(pos);
}

/** The strict pass on one word: hidden whole when it could be a key. */
function strictWord(w: string): string {
  // Markdown and punctuation around a word (**Name**, _note_, "x",) are not part of it.
  const core = w.replace(/^[("'`[{<*_~]+/, '').replace(/[)"'`\]}>.,;:!?*_~]+$/, '');
  // Letters of any script: a key in Cyrillic or Greek look-alikes is still a key.
  const chars = [...core].length;
  if (chars < 6 || !/\p{L}/u.test(core) || !/[^\p{L}\p{M}]/u.test(core) || SAFE_WORD.some(re => re.test(core)) || safeName(core)) return w;
  if (chars < 8 && !(/\p{N}/u.test(core) && (/\p{Lu}/u.test(core) && /\p{Ll}/u.test(core) || /[^\p{L}\p{N}.'’-]/u.test(core)))) return w;
  return w.replace(core, '[value removed]');
}

/**
 * Words that say a password, code, key or card is near, in the languages people type them in. Over-matches by design:
 * a message that says one has no text saved from it at all (see mayHoldSecret).
 */
let secretWordRe: RegExp | null = null;
/** Built on first use, so a bundle that never reads chat keeps none of the list. */
const secretWord = (): RegExp => secretWordRe ??= new RegExp([
  // English, joined into names too (DB_PASSWORD, adminPass, my_pwd)
  'pass(?:w(?:or)?d|phrase|code|key)s?', 'pass ?words?', '(?<![\\p{L}])(?:pwd|pw|pswd|passwd)(?![\\p{L}])', 'secrets?', 'tokens?', 'api ?keys?', '(?:access|private|secret|license|licence|product|recovery|backup|security|auth(?:entication)?|verification|login|sign-?in|one[- ]time|2fa|mfa|otp|access|door|gate|alarm|wifi|wi-fi|safe|lock(?:box)?|garage|entry|promo|unlock) ?(?:keys?|codes?|phrases?|pins?|numbers?)',
  '(?<![\\p{L}])(?:otp|totp|2fa|mfa|cvv|cvc|cvv2|ssn|iban|creds?|credentials?|username|user ?name|bearer|mnemonic|seed|seeds|passkey|keyphrase|pin ?codes?)(?![\\p{L}])',
'(?<![\\p{L}])pins?(?= ?(?:is|are|was|:|=|#|-|code|number|for))',
  '(?:recovery|secret|backup|seed|wallet) (?:phrase|words?|sentence)', '(?<![\\p{L}\\p{N}])\\d{1,2} (?:secret |seed |recovery |backup )?words(?![\\p{L}])',
  '(?:card|account|routing|social security|sort|member(?:ship)?|policy|tax|passport|license|licence|ID) ?(?:number|no\\.?|#)s?',
'(?<![\\p{L}])codes(?![\\p{L}])', '\\d+[- ]?(?:digit|character|char|letter|number)s? (?:codes?|keys?|pins?|passwords?|numbers?)',
  'log ?in (?:details|info)', 'log ?in ?[:=]', 'sign[- ]?in (?:details|info)',
  // Spanish, Portuguese, French, Italian, Catalan, Galician, Basque, Romanian
  'contrase(?:ñ|n)as?', '(?<![\\p{L}])claves?(?![\\p{L}])', 'senhas?', 'mot de passe', '(?<![\\p{L}])mdp(?![\\p{L}])', 'code secret', 'c(?:ó|o)digos?', 'codice', 'parola(?: d.ordine)?', 'contrasenya', 'contrasinal', 'pasahitz', 'parol(?:ă|a|e)', 'chiave',
  // German, Dutch, Nordic, Baltic, Finnish
  'kennw(?:ö|o)rt', 'passw(?:ö|o)rt', 'zugangs(?:code|daten)', 'gehei(?:m|mzahl)', 'wachtwoord', 'toegangscode', 'l(?:ö|o)senord', 'passord', 'adgangskode', 'kodeord', 'salasana', 'tunnussana', 'slapta(?:ž|z)odis', 'salas(?:õ|o)na', 'parole',
  // Slavic, Turkish, Hungarian, Greek, Albanian
  'has(?:ł|l)o', 'heslo', 'geslo', 'lozinka', '(?:š|s)ifr[ae]', '(?<![\\p{L}])(?:ş|s)ifre', 'jelsz(?:ó|o)', 'fjal(?:ë|e)kalim', 'κωδικ', 'συνθηματικ', 'пароль', 'пароля', 'гасло', 'лозинк', 'ключ', '(?<![\\p{L}])код', 'шифр',
  // Asian, Middle Eastern, Indian
  'パスワード', '暗証', '合言葉', '認証コード', '密码', '密碼', '口令', '验证码', '驗證碼', '비밀번호', '암호', '인증번호', '패스워드', 'كلمة (?:المرور|السر)', 'رمز', 'رقم سري', 'סיסמ', 'קוד', 'पासवर्ड', 'कूटशब्द', 'mật khẩu', 'mat khau', 'kata sandi', '(?<![\\p{L}])sandi(?![\\p{L}])', 'รหัส', 'parol(?![\\p{L}])', 'gizli', 'رمزعبور', 'گذرواژه',
].join('|'), 'iu');
/** What follows "the code is" in talk about code, not a code. */
const CODE_TALK = /^(?:merged|clean|messy|ugly|live|deployed|pushed|shipped|fixed|slow|fast|old|new|solid|ok|okay|great|bad|buggy|tested|reviewed|written|finished|complete|up|pending|approved|failing|passing|green|red|outdated|legacy|readable|simple|complex|a|so|too|very|really|pretty|way|all|now|in|on|at|ready|done|broken|fine|good|correct|wrong)$/i;
const STRIP_INVISIBLE = (t: string) => [...t.normalize('NFKC').replace(/[\u2028\u2029\u0085]/g, '\n')].filter(ch => !INVISIBLE.test(ch)).join('');
/**
 * True when a message may hold a password, code, key or card: a word that says so (any language above), anything
 * findSecrets or strictMask would hide, a long digit run, a key typed in groups, or "email / something". The room saves
 * no text from such a message (a neutral title and a link to it instead): precise masking is never the last line.
 */
export function mayHoldSecret(text: string): boolean {
  if (!text) return false;
  // Too long to read in time, or a run no word is: treat it as holding one (nothing of it is kept).
  const folded = text.length > STRICT_MAX_CHARS ? '' : [...text.normalize('NFKC')].filter(ch => !INVISIBLE.test(ch)).join('');
  if (!folded || folded.length > STRICT_MAX_CHARS || /\S{257,}/.test(folded)) return true;
  const t = STRIP_INVISIBLE(text);
  // Look-alike letters or digits (full-width, math bold, Roman numerals, circled): nobody types those for ordinary words.
  if ([...text].some(ch => ch.normalize('NFKC') !== ch && /[A-Za-z0-9]/.test(ch.normalize('NFKC')))) return true;
  if (secretWord().test(t)) return true;
  if (/(?<![\p{L}])PINs?(?![\p{L}])/u.test(t)) return true; // capitals: "pin the tab" is not a PIN
  // "the code is 4471", "code: hunter": a code named, unless what follows is plainly talk about code ("the code is broken").
  for (const m of t.matchAll(/(?<![\p{L}])code\s*(?:is|was|=|:|->|→)\s*([^\s.,;!?]+)/giu))
    if (!NOT_A_SECRET.test(m[1]!) && !CODE_TALK.test(m[1]!)) return true;
  // Links are read by findSecrets (a password or token in one is found there), so the word pass looks past plain ones.
  const words = t.replace(/https?:\/\/[^\s@]+/g, ' ');
  if (findSecrets(text).length || strictMask(words) !== words) return true;
  // A link query value under a secret name (?password=, ?p%61ssword=).
  for (const m of t.matchAll(/[?&;#]([A-Za-z0-9_.%[\]-]+)=[^&#\s]/g)) if (SECRET_PARAM.test(decodeName(m[1]!))) return true;
  // Digits a code or card could be: 6 or more in a row, or 11+ spread over spaces and dashes. Dates and times stay out.
  if (/(?<![\p{L}\p{N}.:/-])\p{N}{6,}(?![\p{L}\p{N}])/u.test(t.replace(/\b(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' '))) return true;
  if ((t.match(/\p{N}[\p{N} -]{9,}\p{N}/gu) ?? []).some(run => run.replace(/\D/g, '').length >= 11)) return true;
  // A key typed in groups: three or more runs of 3-6 letters/digits joined by spaces or dashes, with digits among them.
  for (const m of t.matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]{3,6}(?:[ -][\p{L}\p{N}]{3,6}){2,}(?![\p{L}\p{N}])/gu))
    if (/\p{N}/u.test(m[0]) && /\p{L}/u.test(m[0]) && m[0].split(/[ -]/).filter(g => /\p{N}/u.test(g)).length >= 2) return true;
  // "lorraine@site.com / something", "admin | something": a login pair.
  if (/[\w.+-]+@[\w-]+(?:\.[\w-]+)+\s*[/|:]\s*\S/u.test(t) || /(?<![\p{L}])(?:admin|root|user|sa|postgres|ubuntu)\s*[/|]\s*\S/iu.test(t)) return true;
  return false;
}

/** Text the rules read: code, quoted lines and links left out, so a pasted log or a quote is never a new note. */
export function readableText(text: string): string {
  return text
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split('\n').filter(l => !/^\s*>/.test(l)).join('\n')
    .replace(/https?:\/\/\S+/g, ' ');
}

/** Sentences, each kept short. A list line counts as its own sentence. */
function sentences(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+(?=[A-Z@"'(])/).map(s => flat(s)).filter(s => s.length >= 3).slice(0, 40);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_WORD = `(today|tonight|tomorrow|eod|end of (?:the )?day|end of (?:the )?week|eow|this week|next week|(?:this |next |on )?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|${MONTH_RE}\\.? \\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH_RE}|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?|the \\d{1,2}(?:st|nd|rd|th))`;

/** The day a phrase like "Friday", "next week", "Dec 20" or "12/20" points at, on or after today. */
export function dayFromWords(words: string, today: string): string | null {
  const w = words.toLowerCase().trim().replace(/\s+/g, ' ');
  if (/^(today|tonight|eod|end of (the )?day)$/.test(w)) return today;
  if (w === 'tomorrow') return addDays(today, 1);
  const wd = isoWeekday(today) % 7; // 0 = Sunday
  if (/^(end of (the )?week|eow|this week)$/.test(w)) return addDays(today, (5 - wd + 7) % 7);
  if (w === 'next week') return addDays(today, ((5 - wd + 7) % 7) + 7);
  const day = /^(this |next |on )?(mon|tue|wed|thu|fri|sat|sun)/.exec(w);
  if (day) {
    const target = WEEKDAYS.findIndex(d => d.startsWith(day[2]!));
    let ahead = (target - wd + 7) % 7;
    if (ahead === 0) ahead = 7;
    if (day[1] === 'next ' && ahead < 7) ahead += 7;
    return addDays(today, ahead);
  }
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const pick = (month: number, date: number, year?: number) => {
    if (month < 1 || month > 12 || date < 1 || date > 31) return null;
    let yy = year ?? y;
    if (yy < 100) yy += 2000;
    const out = `${yy}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
    if (year === undefined && out < today) return `${yy + 1}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
    return out;
  };
  let mm = new RegExp(`^${MONTH_RE}\\.? (\\d{1,2})`).exec(w) ?? null;
  if (mm) return pick(MONTHS.indexOf(mm[1]!.slice(0, 3)) + 1, +mm[2]!);
  mm = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH_RE}`).exec(w);
  if (mm) return pick(MONTHS.indexOf(mm[2]!.slice(0, 3)) + 1, +mm[1]!);
  mm = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(w);
  if (mm) return pick(+mm[1]!, +mm[2]!, mm[3] ? +mm[3] : undefined);
  mm = /^the (\d{1,2})/.exec(w);
  if (mm) {
    const n = +mm[1]!;
    if (n < 1 || n > 31) return null;
    return n >= d ? pick(m, n) : m === 12 ? pick(1, n, y + 1) : pick(m + 1, n);
  }
  return null;
}

/** "$1,200", "1200 USD", "€800", "$2.5k": the first amount, in cents. */
export function amountFromText(text: string): number | null {
  const m = /(?:[$€£]\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k)?\b)|(?:\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k)?\s?(?:usd|dollars|eur|euros|gbp|bucks)\b)/i.exec(text);
  if (!m) return null;
  const whole = (m[1] ?? m[4] ?? '').replace(/,/g, '');
  const cents = m[2] ?? m[5] ?? '';
  const k = m[3] ?? m[6];
  let value = Number(whole) * 100 + (cents ? Number(cents.padEnd(2, '0')) : 0);
  if (k) value *= 1000;
  return Number.isFinite(value) && value > 0 && value <= 100_000_000_00 ? Math.round(value) : null;
}

const MENTION = /@([A-Za-z0-9_.-]{1,40})/;
const REQUEST = /\b(can you|could you|can u|would you|will you|please|pls|need you to|make sure|go ahead and|i need (?:you|someone) to|someone (?:needs to|should|please))\b/i;
const TODO_PREFIX = /^\s*(?:todo|to do|to-do|action item|ai|task|next step)s?\s*[:\-–]\s*/i;
const BUG_PREFIX = /^\s*(?:bug|issue|defect)\s*[:\-–]\s*/i;
const BUG = /\b(is broken|are broken|broken|broke|breaks|crash(?:es|ed|ing)?|throws?|500 error|404s?|not working|doesn'?t work|does not work|isn'?t working|won'?t (?:load|open|submit|save|work)|can'?t (?:log ?in|sign ?in|submit|save|load)|fails? to|failing|error message|blank (?:page|screen)|glitch(?:y|es)?|regression|bug)\b/i;
const BLOCKER = /\b(blocked (?:on|by)|i'?m blocked|we'?re blocked|is blocked|blocking|blocker|stuck (?:on|until)|waiting (?:on|for) (?:you|your|the|@|access|credentials|approval|a key|an? \w+ key)|can'?t (?:continue|proceed|go on|move forward|finish|deploy|push|merge)(?: \w+){0,3} (?:until|without)|need (?:access|permission|credentials|the (?:login|password|api key|key|token))|need your (?:login|password|api key|key|token|approval|ok|go)|no access to)\b/i;
const OUTAGE = /\b(site is down|site'?s down|(?:prod|production|the site|the app|checkout|the server|website) (?:is|went|'s) (?:down|offline)|outage|down for everyone|500s? on (?:prod|production|the live site)|live site is (?:broken|down))\b/i;
const DECISION_PREFIX = /^\s*(?:decision|decided|final(?: call| answer)?|we(?:'ve| have)? decided(?: to)?|agreed)\s*[:\-–]\s*/i;
const DECISION_SOFT = /\b(let'?s go with|we'?ll go with|going with|we decided|we'?ve decided|decided to|final call|agreed(?:,| to)|approved|ship it as is|sign(?:ed)? off on)\b/i;
const PROMISE = /\b(i'?ll|i will|i'?m going to|i am going to|will have (?:it|this|that)|will get (?:it|this|that|you)|will send|let me get back)\b/i;
const DATE_CUE = /\b(deadline|due|launch(?:es|ing)?|go(?:es)? live|going live|ship(?:s|ping)?|deliver(?:y|ed)?|handoff|hand-off|release|kickoff|demo|review meeting|ready)\b/i;
const MONEY_CUE = /\b(invoice[sd]?|quote[sd]?|estimate|budget|deposit|refund|retainer|paid|payment|pay (?:you|us|the)|charge|overdue|price|pricing|rate|cost(?:s)?|fee)\b/i;
const INVOICE_CUE = /\b(send (?:the |an |my |our )?invoice|invoice (?:them|the client|for)|bill (?:them|the client|for)|ready to invoice|time to invoice)\b/i;
const QUOTE_CUE = /\b(send (?:a |the |them a )?quote|quote (?:for|them|it)|need a quote|estimate for|how much (?:would|will|does) (?:it|this|that) cost)\b/i;
const BUDGET_CUE = /\b(budget (?:is|of|at)|our budget|total budget|budget'?s)\b/i;
const SCOPE_CUE = /\b(can you also|could you also|can we also|also add|one more (?:thing|page|feature)|another (?:page|feature|section)|add (?:a|an) (?:new )?(?:page|section|feature|blog|shop|store|form|login|booking)|new (?:page|feature|section) for|we'?d (?:also )?like (?:to add|a)|change (?:the|it) to|out of scope|not in (?:the )?(?:quote|scope|contract)|extra (?:work|cost|page))\b/i;
const ASSET_CUE = /\b(send (?:us |me )?(?:your|the) (?:logo|photos?|images?|copy|content|text|brand(?:ing)? (?:guide|files)|fonts?|login|access|credentials|domain|files?)|(?:need|waiting (?:on|for)) (?:your|the client'?s|their) (?:logo|photos?|images?|copy|content|text|brand(?:ing)?|fonts?|files?|domain|login|access))\b/i;
const STATUS_OFF = /\b(we'?re behind|we are behind|falling behind|off track|going to miss|won'?t make (?:it|the deadline)|slipping|delayed|running late)\b/i;
const STATUS_RISK = /\b(at risk|tight on time|might slip|could slip|cutting it close|behind schedule)\b/i;
const STATUS_OK = /\b(on track|ahead of schedule|on schedule|all good for (?:launch|the deadline))\b/i;
const TIME_SPENT = /\b(?:spent|took(?: me)?|worked|logged|put in)\s+(\d+(?:\.\d+)?)\s*(h|hrs?|hours?|m|mins?|minutes?)\b/i;
const QUESTION_START = /^(should|do|does|did|can|could|would|will|is|are|what|which|when|where|who|how|why)\b/i;

function titleFrom(sentence: string, strip?: RegExp): string {
  let t = sentence.replace(TODO_PREFIX, '').replace(BUG_PREFIX, '').replace(DECISION_PREFIX, '');
  if (strip) t = t.replace(strip, '');
  t = t.replace(/^\s*(?:@[A-Za-z0-9_.-]+[,:]?\s*)+/, '').replace(/^(hey|hi|so|ok|okay|also|and|but|btw)[,\s]+/i, '');
  return cap(clip(t.replace(/[\s,;:–-]+$/, '')));
}

/**
 * Every signal in one message. At most one of each kind (the first sentence that says it), so a long message gives a
 * few notes, not dozens. Private messages, automation posts and the room's own notices are never passed in.
 */
export function readChatSignals(input: ChatSignalInput): ChatSignal[] {
  const out: ChatSignal[] = [];
  const has = new Set<ChatSignalKind>();
  const add = (s: ChatSignal) => { if (!has.has(s.kind)) { has.add(s.kind); out.push(s); } };
  const today = dayIn(input.now, input.timeZone ?? 'UTC');
  const ais = new Set((input.aiHandles ?? []).map(h => h.toLowerCase()));

  // Secrets first, on the whole text (a key pasted in a code block is still a key).
  const keys = findSecrets(input.text).filter(k => !k.weak);
  if (keys.length) add({ kind: 'secret', route: 'vault', sure: true, secretName: keys[0]!.name,
    title: keys.length === 1 ? `Looks like ${keys[0]!.what} was pasted in chat` : `Looks like ${keys.length} keys were pasted in chat` });

  // Every other signal reads the text with its keys already hidden, so no title, quote or cut can carry part of a key.
  const readable = readableText(strictMask(input.text));
  if (readable.replace(/\s+/g, '').length < 6 && !input.answersDecision) return out;
  const lines = sentences(readable);
  const human = input.author === 'human';
  const team = !input.client;
  const firstMention = (s: string) => MENTION.exec(s)?.[1];
  const dateIn = (s: string): string | null => {
    // "this"/"next" stay in the day words ("Next Friday is the deadline" is a week on, not this Friday).
    const m = new RegExp(`\\b(?:by|on|before|until|for|is|=|due)?\\s*${DAY_WORD}\\b`, 'i').exec(s);
    return m ? dayFromWords(m[1]!, today) : null;
  };

  if (input.answersDecision && team) {
    add({ kind: 'decision', route: 'decision_log', title: cap(clip(`${flat(strictMask(input.answersDecision)).replace(/\?+$/, '')}: ${flat(readable) || 'answered'}`)), sure: true });
  }

  for (const s of lines) {
    // Outage: always worth a look, from anyone, AI or person.
    if (OUTAGE.test(s)) add({ kind: 'outage', route: 'triage', title: titleFrom(s), sure: true });

    if (BUG_PREFIX.test(s) || (human && BUG.test(s) && !/\b(fixed|resolved|no longer|not a bug|isn'?t a bug)\b/i.test(s)))
      add({ kind: 'bug', route: 'triage', title: titleFrom(s), sure: BUG_PREFIX.test(s) || /\b(is broken|still broken|broken again|crash|not working|doesn'?t work|won'?t|can'?t|500 error|blank page)\b/i.test(s) });

    if (BLOCKER.test(s) && !/\b(no longer|not) blocked\b|\bunblocked\b/i.test(s))
      add({ kind: 'blocker', route: 'triage', title: titleFrom(s), sure: true, target: firstMention(s) });

    const target = firstMention(s);
    const toAi = !!target && ais.has(target.toLowerCase());
    const asked = TODO_PREFIX.test(s) || (REQUEST.test(s) && (!!target || /^(please|pls|can you|could you)\b/i.test(s)));
    if (human && asked && !QUOTE_CUE.test(s) && !(input.client && SCOPE_CUE.test(s)))
      add({ kind: 'ask', route: toAi ? 'triage' : 'reminder', title: titleFrom(s), sure: TODO_PREFIX.test(s) || !!target, target, dueDay: dateIn(s) ?? undefined });
    else if (target && /\?\s*$/.test(s) && (QUESTION_START.test(s.replace(/^(?:@[A-Za-z0-9_.-]+[,:]?\s*)+/, '')) || /\?\s*$/.test(s)) && !toAi)
      add({ kind: 'question', route: 'reminder', title: titleFrom(s), sure: true, target });

    if (team && (DECISION_PREFIX.test(s) || (human && DECISION_SOFT.test(s) && !/\?\s*$/.test(s))))
      add({ kind: 'decision', route: 'decision_log', title: titleFrom(s), sure: DECISION_PREFIX.test(s) });

    if (human && PROMISE.test(s)) {
      const due = dateIn(s);
      if (due) add({ kind: 'promise', route: 'reminder', title: titleFrom(s), sure: true, dueDay: due });
    }

    if (DATE_CUE.test(s) && !PROMISE.test(s)) {
      const due = dateIn(s);
      if (due) add({ kind: 'date', route: 'due_date', title: titleFrom(s), sure: false, dueDay: due });
    }

    if (human && team && ASSET_CUE.test(s)) add({ kind: 'asset', route: 'asset_request', title: titleFrom(s), sure: false, dueDay: dateIn(s) ?? undefined });
    else if (human && input.client && ASSET_CUE.test(s)) { /* a client saying what they need from us: an ask, read above */ }

    if (human && SCOPE_CUE.test(s) && (input.client || /\b(out of scope|not in (?:the )?(?:quote|scope|contract)|extra (?:work|cost|page))\b/i.test(s)))
      add({ kind: 'scope', route: 'change_request', title: titleFrom(s), sure: false, amountCents: amountFromText(s) ?? undefined });

    const amount = amountFromText(s);
    if (human && (INVOICE_CUE.test(s) || QUOTE_CUE.test(s) || BUDGET_CUE.test(s) || (amount !== null && MONEY_CUE.test(s)))) {
      const route: ChatRoute = INVOICE_CUE.test(s) ? 'invoice' : QUOTE_CUE.test(s) ? 'quote' : BUDGET_CUE.test(s) && amount !== null ? 'budget' : 'decision_log';
      add({ kind: 'money', route, title: titleFrom(s), sure: false, amountCents: amount ?? undefined });
    }

    if (human && team) {
      const health = STATUS_OFF.test(s) ? 'off_track' : STATUS_RISK.test(s) ? 'at_risk' : STATUS_OK.test(s) ? 'on_track' : null;
      if (health) add({ kind: 'status', route: 'project_update', title: titleFrom(s), sure: false, health });
      const t = TIME_SPENT.exec(s);
      if (t) {
        const n = Number(t[1]), minutes = Math.round(/^h/i.test(t[2]!) ? n * 60 : n);
        if (minutes >= 5 && minutes <= 24 * 60) add({ kind: 'time', route: 'time_entry', title: titleFrom(s), sure: false, minutes });
      }
    }
  }
  // The titles here are read in memory only (to tell "said again"); the room saves neutralTitle, never these words.
  return out;
}

/** Words of a title, for "is this the same as an item already waiting". */
export function signalWords(title: string): Set<string> {
  const stop = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'is', 'it', 'this', 'that', 'with', 'can', 'you', 'please', 'we', 'i', 'be', 'at', 'my', 'our', 'your']);
  return new Set(title.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !stop.has(w)));
}
/**
 * How much two titles say the same thing (0..1): the share of the shorter one's words the other has, once they share at
 * least half their words overall. "Page alpha crashes" and "Page bravo crashes" stay apart (0.75); "Contact form broken
 * on iPhone" and "The contact form is broken on iPhone Safari too" match (1).
 */
export function signalOverlap(a: string, b: string): number {
  const x = signalWords(a), y = signalWords(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  const jaccard = both / (x.size + y.size - both);
  return jaccard >= 0.5 ? both / Math.min(x.size, y.size) : jaccard;
}
/** Two titles are the same item at or above this. */
export const SIGNAL_SAME = 0.8;

/** What stands in for a secret: a label only ("[GitHub token removed]"), not one character of the secret. */
export const secretLabel = (f: Pick<FoundSecret, 'what'>): string => `[${f.what.replace(/^an? /, '')} removed]`;
/** Hides every pasted secret: each becomes its label, so nothing of it is kept anywhere the text goes. */
export function maskSecrets(text: string): string {
  let out = text;
  // From the end, so earlier positions stay right. A private key loses its whole block, body and footer included.
  for (const f of findSecrets(text).reverse()) out = out.slice(0, f.start) + secretLabel(f) + out.slice(f.end);
  return out;
}
