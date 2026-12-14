import { MAX_ATTACHMENTS } from './limits.js';

/**
 * Files a relayed AI (Codex, Gemini, Grok, Antigravity, Hermes, custom) made and wants people to see. It cannot call
 * Claude Code's publish_file tool, so it ends its reply with one [[ATTACH path]] line per file, and the bridge uploads
 * each file from its working folder and puts it on the reply. Paths are relative to that folder.
 */

/** What a relayed AI with a working folder is told. Plain words: people see what it says about it. */
export const RELAY_ATTACH_RULE = 'To share a file you made for people to see (a page, an image, a document), end your reply with one line per file: ' +
  `[[ATTACH path/in/your/folder]] (up to ${MAX_ATTACHMENTS}). The bridge puts the file on your reply so everyone in the chat can open it. ` +
  'Never tell people to open a file on your owner\'s computer: they cannot reach it. When you open a pull request, give its full link.';

// Linear: one line, no nested repetition. The path cannot hold a bracket or a line break. A bare "ATTACH: path" line is
// read the same way: models drop the brackets (11-25 test: Codex posted one, raw path and all, into the room).
const ATTACH_LINE = /^[ \t]*(?:\[\[ATTACH[ \t]+([^\]\r\n]{1,300})\]\]|ATTACH:[ \t]*([^\[\]\r\n]{1,300}))[ \t]*(?:\r?\n|$)/gim;

/** The reply without its [[ATTACH ...]] lines, and the paths they named (unique, in order, at most MAX_ATTACHMENTS). */
export function parseAttaches(reply: string): { text: string; paths: string[]; skipped: string[] } {
  const all = [...new Set([...reply.matchAll(ATTACH_LINE)].map(m => (m[1] ?? m[2])!.trim()).filter(Boolean))];
  const text = reply.replace(ATTACH_LINE, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, paths: all.slice(0, MAX_ATTACHMENTS), skipped: all.slice(MAX_ATTACHMENTS) };
}

/** The reply without [[ATTACH ...]] lines (for a reply that may not attach, such as a private answer). */
export const stripAttaches = (reply: string): string => parseAttaches(reply).text;

/** Names never attached, wherever they are: secrets and keys a file listing could reach. */
const SECRET_NAME = /^(?:\.env.*|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx|keystore|jks))$/i;

/**
 * Why a path an AI named may not be attached, before the bridge looks at the disk; null when it may be tried.
 * Relative paths only (an absolute one is checked against the folder by the bridge), no `..`, no hidden files or
 * folders (.env, .git, .ssh) and no key files. The bridge still confines the real path to the folder.
 */
export function attachPathProblem(path: string): string | null {
  const p = path.replace(/\\/g, '/');
  if (!p || p.length > 300 || /[\x00-\x1f\x7f]/.test(p)) return 'that is not a file name';
  const parts = p.split('/').filter(s => s !== '' && s !== '.');
  if (!parts.length) return 'that is not a file name';
  if (parts.includes('..')) return 'it is outside the working folder';
  if (parts.some(s => s.startsWith('.'))) return 'hidden files and folders are never shared';
  if (SECRET_NAME.test(parts.at(-1)!)) return 'it looks like a secret or key file';
  return null;
}
