import { MAX_THINKING_CHARS, MAX_WS_FRAME_BYTES } from './limits.js';

/**
 * An AI's reasoning, kept apart from its answer. Only what the model or its API actually returned counts as thinking:
 * `<think>…</think>` blocks inline in the reply (DeepSeek R1, Qwen, Ollama thinking models) and the separate reasoning
 * fields some APIs send (`reasoning_content`, `reasoning`, `thinking`). Nothing is ever made up here.
 */
export interface Reasoned { text: string; thinking?: string }

const THINK_RE = /<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi;
// A reply cut off mid-thought (token limit) can open a block it never closes; everything after it is reasoning.
const OPEN_THINK_RE = /<think(?:ing)?>([\s\S]*)$/i;

/** The reasoning as stored: trimmed, capped, left out when empty. */
export function cleanThinking(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return undefined;
  const chars = [...text];
  return chars.length > MAX_THINKING_CHARS ? `${chars.slice(0, MAX_THINKING_CHARS - 1).join('').trimEnd()}…` : text;
}

/** Keep the answer when JSON escaping would make the optional reasoning too large for a room frame. */
export function fittingReplyThinking(text: string, thinking?: string): string | undefined {
  if (!thinking) return undefined;
  const frameBytes = new TextEncoder().encode(JSON.stringify({ text, thinking })).length;
  // Reserve space for the command name, request ID, and linked room IDs.
  return frameBytes + 512 <= MAX_WS_FRAME_BYTES ? thinking : undefined;
}

/** The answer without its `<think>` blocks, and the reasoning (from those blocks plus any separate field) on its own. */
export function splitThinking(content: string, ...fields: unknown[]): Reasoned {
  const found: string[] = [];
  for (const f of fields) if (typeof f === 'string' && f.trim()) found.push(f.trim());
  let text = content.replace(THINK_RE, (_, inner: string) => { if (inner.trim()) found.push(inner.trim()); return ''; });
  const open = text.match(OPEN_THINK_RE);
  if (open) { if (open[1]!.trim()) found.push(open[1]!.trim()); text = text.slice(0, open.index); }
  const thinking = cleanThinking(found.join('\n\n'));
  return thinking ? { text: text.trim(), thinking } : { text: text.trim() };
}
