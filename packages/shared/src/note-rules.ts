import { MAX_NOTE_RULE_CHARS } from './limits.js';

const ruleBoundary = /^[ \t]*(`{3,}|~{3,})([^\r\n]*)|\r?\n(?:[ \t]*\r?\n)+/gm;

export interface NoteRulePassage { start: number; end: number; text: string }

/** Exact UTF-16 paragraph ranges with any fenced code excluded from eligible rule text. */
export function noteRulePassages(body: string): NoteRulePassage[] {
  const passages: NoteRulePassage[] = [];
  let start = 0;
  let fenced = false;
  let fence: string | undefined;
  const add = (end: number) => {
    if (fenced || end - start > MAX_NOTE_RULE_CHARS) return;
    const text = body.slice(start, end);
    if (text.trim()) passages.push({ start, end, text });
  };
  for (const boundary of body.matchAll(ruleBoundary)) {
    const marker = boundary[1];
    if (marker) {
      fenced = true;
      if (!fence) fence = marker;
      else if (fence[0] === marker[0] && marker.length >= fence.length && !boundary[2]?.trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    add(boundary.index);
    start = boundary.index + boundary[0].length;
    fenced = false;
  }
  add(body.length);
  return passages;
}
