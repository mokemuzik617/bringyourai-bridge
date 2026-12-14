import { z } from 'zod';
import { PM_MAX_QUOTE_LINES } from '../../limits.js';
import type { PmAiAction, PmSlice } from '../ai-actions.js';
import type { PmCommandInput } from '../protocol.js';
import type { PmQuote, PmQuoteLine } from '../types.js';
import { formatMoney } from '../money.js';
import { pmDataLine } from '../text.js';
import { readRow } from './read.js';

/**
 * S4 Money: the room's Lead AI drafts quotes from a client's brief; a person edits and sends them. Every other money
 * action (time, rates, invoices, retainers) is people only. AI time is recorded by the room itself (session/pm/time.ts).
 */

const toCents = (dollars: number) => Math.round(dollars * 100);
/** "$1,200.50" or "1200" as cents, or null. */
function priceCents(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, '');
  const n = Number(clean);
  return clean && Number.isFinite(n) && n >= 0 && n < 100_000_000 ? toCents(n) : null;
}
/** Quote lines a relayed AI wrote, one "- what :: qty :: $price" per line; anything else is skipped. */
export function parseQuoteLines(block: string): PmQuoteLine[] {
  const lines: PmQuoteLine[] = [];
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('-')) continue;
    const parts = line.slice(1).split('::').map(p => p.trim());
    if (parts.length !== 3) continue;
    const [text, qtyText, price] = parts as [string, string, string];
    const qty = Number(qtyText);
    const unitCents = priceCents(price);
    if (!text || text.length > 300 || !(qty > 0 && qty <= 100_000) || unitCents === null) continue;
    lines.push({ text, qty, unitCents });
    if (lines.length >= PM_MAX_QUOTE_LINES) break;
  }
  return lines;
}

const quoteDraft: PmAiAction = /* @__PURE__ */ (() => ({
  tool: 'quote_draft',
  description: 'Drafts a quote for the client from their brief (Lead AI only): a title and priced lines. A person reviews, edits and sends it; you never send it.',
  input: {
    title: z.string().min(1).max(200).describe('What the quote is for, e.g. "Acme Bakery website".'),
    projectId: z.number().int().positive().optional().describe('The milestone it belongs to (its id), when there is one.'),
    lines: z.array(z.object({ text: z.string().min(1).max(300), qty: z.number().positive(), unitPrice: z.number().min(0).describe("Price per unit in the project's currency, e.g. 1200.") }))
      .max(PM_MAX_QUOTE_LINES).describe('One line per piece of work.'),
  },
  leadOnly: true,
  command(args) {
    const lines = ((args.lines as { text: string; qty: number; unitPrice: number }[] | undefined) ?? []).map(l => ({ text: l.text, qty: l.qty, unitCents: toCents(l.unitPrice) }));
    return { type: 'pm_quote_draft', title: String(args.title), ...(typeof args.projectId === 'number' ? { projectId: args.projectId } : {}), lines };
  },
  // One block: the title line, the item lines, then [[/QUOTE]]. Item text may not hold "[" (that ends the block). Linear: one character class.
  relayLine: /^[ \t]*\[\[QUOTE[ \t]+([^\]\r\n]{2,200})\]\][ \t]*\r?\n([^[]{0,8000})\[\[\/QUOTE\]\][ \t]*$/gim,
  fromLine(match): PmCommandInput | null {
    const title = match[1]!.trim();
    if (!title) return null;
    return { type: 'pm_quote_draft', title, lines: parseQuoteLines(match[2] ?? '') };
  },
  howTo: 'To draft a quote from a client brief, write [[QUOTE title]] on its own line, then one line per item as "- what :: qty :: $price", then [[/QUOTE]]. A person reviews and sends it.',
  done(result) {
    const q = result as Partial<PmQuote> | null;
    return q && typeof q.id === 'number'
      ? `Drafted quote Q${q.id}${q.title ? ` ${q.title}` : ''} (${formatMoney(q.totalCents ?? 0)}). Someone on the team reviews it on Tools › Quotes before it goes to the client.`
      : 'Drafted the quote. Someone on the team reviews it before it goes to the client.';
  },
}))();

export const moneyActions: PmSlice = {
  actions: [quoteDraft, /* @__PURE__ */ readRow('quote_list', 'Lead AI only: list quotes with their Q numbers, lines and status.', 'pm_quote_list')],
  briefs: [{
    area: 'quotes', leadOnly: true,
    async read(hub) {
      const list = await hub.request<{ quotes?: PmQuote[] } | null>({ type: 'pm_quote_list' } as never);
      const drafts = (list?.quotes ?? []).filter(q => q.status === 'draft').slice(0, 5);
      return drafts.length ? `Quote drafts waiting for a person: ${drafts.map(q => `Q${q.id} "${pmDataLine(q.title.replace(/"/g, ' '), 120)}" (${formatMoney(q.totalCents)})`).join('; ')}.` : null;
    },
  }],
};
