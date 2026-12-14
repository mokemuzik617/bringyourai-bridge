/**
 * Outside text (a website form, an email, a client's request, a page title) reaches an AI only as data. pmDataLine
 * makes it one line (every run of whitespace, line breaks included, becomes one space) and breaks "[[" so nothing in
 * it can ever read as a project action line, however an AI echoes it.
 */
export function pmDataLine(text: string | null | undefined, max: number): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').replace(/\[\[/g, '[ [').replace(/\]\]/g, '] ]').trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…` : flat;
}

/** A brief section's text with any line that starts like an action line ("[[") broken, as a last guard. */
export const pmDefuseLines = (text: string): string => text.replace(/^([ \t]*)\[\[/gm, '$1[ [');
