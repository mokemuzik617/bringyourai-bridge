import { chatFenceAfterLine } from './chat-mentions.js';

export const CHAT_CODE_FENCE_RE = /```([\w+#.-]*)[ \t]*\n?([\s\S]*?)(?:```|$)/g;
const PARAGRAPH_RE = new RegExp(`${CHAT_CODE_FENCE_RE.source}|\\r?\\n(?:[ \\t]*\\r?\\n)+`, 'g');

export interface ChatParagraph { start: number; end: number; text: string }

/** Exact paragraph ranges. Draft priority can require complete fences using the same rules as chat mentions. */
export function chatParagraphs(text: string, options?: { completeFencesOnly?: boolean }): ChatParagraph[] {
  const paragraphs: ChatParagraph[] = [];
  let start = 0;
  const add = (end: number) => {
    const part = text.slice(start, end);
    if (part.trim()) paragraphs.push({ start, end, text: part });
  };
  if (options?.completeFencesOnly) {
    const lines = text.split(/(\r?\n)/);
    let offset = 0;
    let previousBreakLength = 0;
    let fence: string | undefined;
    for (let index = 0; index < lines.length; index += 2) {
      const line = lines[index]!;
      const lineBreak = lines[index + 1] ?? '';
      if (!fence && previousBreakLength && lineBreak && /^[ \t]*$/.test(line)) {
        add(offset - previousBreakLength);
        start = offset + line.length + lineBreak.length;
      }
      fence = chatFenceAfterLine(line, fence);
      offset += line.length + lineBreak.length;
      previousBreakLength = lineBreak.length;
    }
    if (!fence) add(text.length);
    return paragraphs;
  }
  for (const boundary of text.matchAll(PARAGRAPH_RE)) {
    if (boundary[0].startsWith('```')) continue;
    add(boundary.index);
    start = boundary.index + boundary[0].length;
  }
  add(text.length);
  return paragraphs;
}
