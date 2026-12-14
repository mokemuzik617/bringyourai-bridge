/**
 * The AI folder: every room's shared folder of Markdown files that its AIs (any vendor) and its people read and write.
 * It is where an AI keeps what should outlast one chat: decisions, preferences, the plan, what it learned. Every room
 * has one from the start, old rooms included: a room that never wrote to it shows the starter README below.
 */

/** Files per room, the longest file, and the whole folder, in characters. A file fits one 64 KB WebSocket frame. */
export const MAX_AI_FOLDER_FILES = 40;
export const MAX_AI_FOLDER_FILE_CHARS = 16_000;
export const MAX_AI_FOLDER_TOTAL_CHARS = 200_000;

/**
 * A file path: up to two folders deep, each part starting with a letter or digit, ending in .md. No `..`, no leading
 * slash, no backslashes. Examples: memory.md, plan.md, people/moe.md, decisions/2026-11.md.
 */
export const AI_FOLDER_PATH = /^(?:[A-Za-z0-9][A-Za-z0-9 _-]{0,47}\/){0,2}[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}\.md$/;
export const MAX_AI_FOLDER_PATH_CHARS = 180;

export function validAiFolderPath(path: string): boolean {
  return path.length <= MAX_AI_FOLDER_PATH_CHARS && AI_FOLDER_PATH.test(path);
}

/** One file as the list shows it: no body. `updatedBy` is a member id, or '' for the starter file the room made. */
export interface AiFolderEntry {
  path: string;
  chars: number;
  revision: number;
  updatedAt: number;
  updatedBy: string;
}
export interface AiFolderFile extends AiFolderEntry { body: string }

export const AI_FOLDER_README_PATH = 'README.md';
export const AI_FOLDER_README = [
  '# AI folder',
  '',
  "This project's shared Markdown folder. Every AI in the project can read and write these files, and so can the people here.",
  '',
  'Use it for what should outlast one chat:',
  '- `memory.md`: decisions, preferences and facts worth remembering',
  '- `plan.md`: the current plan and the next steps',
  '- Anything else: one topic per file, in folders if it helps',
  '',
  'Keep files short and current. Update a file instead of adding a near copy, and never save passwords, keys or private details.',
  '',
].join('\n');
