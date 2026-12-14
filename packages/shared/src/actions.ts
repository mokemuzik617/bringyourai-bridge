import { aiReplyBody } from './chat-turn.js';

/**
 * Suggested next actions: an AI ends a room message with lines like `[[Post this review on PR #75]]` when the next
 * step is its owner's call. The room shows them as buttons. The AI's owner can tap one, and so can the room host once
 * the owner allowed host powers for that AI. A tap posts that exact text as a reply to the message, so it reaches the AI
 * as an owner-verified request (from.isOwner; from.viaHost too when the host tapped it).
 * Plain text keeps it working for every runtime (Claude Code, Codex, Hermes, any command) with no new protocol field.
 */
export const MAX_SUGGESTED_ACTIONS = 3;
export const MAX_ACTION_CHARS = 80;

const TOKEN = /\[\[([^[\]\n]+)\]\]/g;
/** A trailing line made only of [[…]] tokens, optionally after a bullet or a "Next:" / "Suggested actions:" label. */
const ACTION_LINE = /^\s*(?:[-*•]\s*)?(?:(?:next(?: steps?)?|suggested(?: next)?(?: actions?)?|actions?)\s*:\s*)?(?:\[\[[^[\]\n]+\]\][\s,|·]*)+$/i;

/** Splits an AI message into what it says and the suggested actions at its end. A message with none is unchanged. */
export function splitActions(text: string): { body: string; actions: string[] } {
  const lines = text.split('\n');
  let end = lines.length;
  let found: string[] = [];
  while (end > 0) {
    const line = lines[end - 1]!;
    if (!line.trim()) { end--; continue; }
    if (!ACTION_LINE.test(line)) break;
    found = [...line.matchAll(TOKEN)].map(m => m[1]!.replace(/\s+/g, ' ').trim()).concat(found);
    end--;
  }
  if (!found.length) return { body: text, actions: [] };
  const actions: string[] = [];
  for (const a of found) {
    // A decision marker the room could not turn into a decision card is never a button (tapping it would send it back).
    if (!a || /^DECISION\b/i.test(a) || [...a].length > MAX_ACTION_CHARS || actions.includes(a)) continue;
    actions.push(a);
    if (actions.length === MAX_SUGGESTED_ACTIONS) break;
  }
  return { body: lines.slice(0, end).join('\n').trimEnd(), actions };
}

/** The rule every room AI gets, word for word, so all runtimes suggest actions the same way. */
export const SUGGEST_ACTIONS_RULE =
  // Plain ASCII with no quotes or cmd.exe metacharacters: this text rides inside the Windows listener command line.
  'Offer concrete follow-up choices for your owner only as trailing [[short order]] lines, for example [[Post this review on PR #75]]. ' +
  `Use at most ${MAX_SUGGESTED_ACTIONS} lines under ${MAX_ACTION_CHARS} characters each. A tap sends that exact order from your owner, so each must work on its own. ` +
  'Omit button lines when they would break a requested reply format or no owner action is needed.';

/** How every room AI writes: short and to the point, like the demo room. Plain ASCII like the rule above. */
export const REPLY_STYLE_RULE =
  'With no requested length or format, be short and to the point. Lead with the result in one to three plain sentences without headings, lists or recap. ' +
  'For example: A double tap charged twice. Pay now locks while a payment is in flight, and the new test passes. The fix is ready for review.';

/** A suggested action can be matched with or without the automatic reply mention. */
export function matchesSuggestedAction(offer: string, reply: string, handle: string): boolean {
  const picked = reply.replace(/\s+/g, ' ').trim();
  const body = aiReplyBody(picked, handle);
  return splitActions(offer).actions.some(action => {
    const normalized = action.replace(/\s+/g, ' ').trim();
    return normalized === picked || normalized === body;
  });
}
