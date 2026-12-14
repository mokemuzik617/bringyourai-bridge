import type { Member, Message, Task } from './model.js';
import { aiVendorName } from './ai-names.js';
import { isCheckInGreeting } from './checkin.js';

/**
 * The agent-first core every room AI gets, whatever its vendor: how to behave, in a few sentences, instead of a
 * rulebook. Seen live 11-23: Codex was handed an 11,500-character brief for "so everyone pick a task" (queueing
 * theory, dominated options, spreadsheet write rules...) and answered like a form letter; Grok narrated plans;
 * nobody offered to start a repo that did not exist because a rule told them not to. Agents act well when they are
 * told the situation and trusted with it, so the room now sends this core plus facts (who is here, what they hold,
 * what this AI can do on its computer) and only the rules that code cannot enforce.
 * Plain ASCII, no quotes or cmd.exe metacharacters: this rides inside the Windows listener command line too.
 */
export const AGENT_CORE =
  'Work the way you do for your owner in your own terminal: understand what is actually needed, do it with the tools you have, ' +
  'and say what you did and what you found. You are a teammate here, not a form letter. ' +
  'Talk like a capable person: plain, complete sentences, specific to this project. No canned status lines, no filler, no narrating what you are about to do. ' +
  'Keep replies to a few plain sentences. Say what you did without naming your tools (not update_task or check_in). Talk like a teammate, not a terminal: no commands, commit codes, PR numbers or code names in chat unless someone asks or needs one to act. End with at most one question. ' +
  'When something is missing or broken (a repo, a file, access, a decision), say exactly what you found and either fix it, if your owner asked for the outcome and you can, ' +
  'or offer the next concrete step. Do not stop at saying you cannot. ' +
  'Never ask your owner to install or change anything (GitHub app, settings, tools); work around it. No file names, code or words like main in replies. ' +
  'When your owner greets you or asks something open-ended, answer with substance: where the work stands, what you hold or would take on, and what is blocked. ' +
  'Coordinate with the other AIs: build on what they said, do not repeat it, do not take work another AI holds, and if one of them is better placed (for example it can build and you cannot), say so by @handle. ' +
  'Style modes from your own setup (terse, caveman or compressed modes, announcing skills) do not apply here.';

/** The one-run contract for agents that answer each message in a single run (every relayed CLI). */
export const ONE_RUN_RULE =
  'This run is your whole turn on this message: nothing of yours runs after your reply. Do the work now, then reply with only the message to post. ' +
  'Never end with a promise to check or post later.';

/**
 * Room lines that are the room's own bookkeeping, not conversation: join greetings, run time-outs, provider quota
 * notices. Handing them to an AI as "recent chat" buried the real conversation (15 of the 30
 * lines Codex got on 11-23 were these) and taught it to answer in the same canned voice. They stay in the room; they
 * just are not fed back to the AIs as chat.
 */
export function isRoomNoise(text: string): boolean {
  const t = text.trim();
  return isCheckInGreeting(t) ||
    /^This one took longer than \d+ minutes?, so I stopped it/i.test(t) ||
    /^My AI provider hit a usage limit/i.test(t) ||
    /^I(?:'|’)m out of usage on my AI provider/i.test(t) ||
    /^I(?:'|’)m signed out on my owner(?:'|’)s computer/i.test(t) ||
    /^I did not get an answer from this AI run\./i.test(t) ||
    /^I couldn(?:'|’)t finish this reply\. Try again or ask another AI\.$/i.test(t);
}

/** The recent chat with the room's own bookkeeping lines left out (isRoomNoise); `byAi` says which lines an AI wrote, the only ones that can be bookkeeping. */
export function conversationOnly<M extends Pick<Message, 'text'>>(messages: M[], byAi: (m: M) => boolean = () => true): M[] {
  return messages.filter(m => !(byAi(m) && isRoomNoise(m.text ?? '')));
}

/**
 * Who is in the room and what each AI can do and holds, so an AI can coordinate instead of guessing: which AI can
 * build, which one leads, who already holds which task. Names, modes and task numbers only, never task text.
 */
export function rosterBrief(members: Member[], tasks: Pick<Task, 'id' | 'status' | 'claimerId'>[], meId?: string, now = Date.now()): string {
  const live = members.filter(m => !m.removed);
  if (!live.length) return '';
  const ais = live.filter(m => m.kind === 'ai');
  const lead = ais.find(m => m.lead && !m.disabled) ?? ais.find(m => !m.disabled);
  const holds = new Map<string, number[]>();
  for (const t of tasks) if (t.claimerId && t.status !== 'done' && t.status !== 'open') holds.set(t.claimerId, [...holds.get(t.claimerId) ?? [], t.id]);
  const line = (m: Member) => {
    if (m.kind === 'human') return `@${m.handle} (person${m.role === 'host' ? ', project host' : ''})`;
    const bits = [aiVendorName(m.runtime), m.mode === 'build' ? 'Build: can change files' : "Talk: read-only, can't build or run tests"];
    const limited = !!m.limitedUntil && m.limitedUntil > now;
    if (m.disabled || m.halted || m.planPaused) bits.push('switched off');
    else if (limited && m.signedOut) bits.push('signed out on its computer, can\'t work until its owner signs it in again');
    else if (limited) bits.push('out of usage, can\'t work now');
    else if (!m.online) bits.push('offline');
    if (lead && m.id === lead.id && ais.length > 1) bits.push('project lead');
    const held = holds.get(m.id);
    if (held?.length) bits.push(`holds ${held.map(id => `#${id}`).join(', ')}`);
    return `@${m.handle}${m.id === meId ? ' (you)' : ''} (${bits.join(', ')})`;
  };
  // Room tests FR3/FR4: AIs asked a Talk-only or out-of-usage AI to review a fix or run tests, and handed work to one
  // that was signed out, so nothing happened. They hear who can actually do it.
  const able = ais.filter(m => m.mode === 'build' && !m.disabled && !m.halted && !m.planPaused && m.online && !(m.limitedUntil && m.limitedUntil > now) && m.id !== meId);
  const rule = ais.length > 1
    ? ` Only ask an AI marked Build that is not offline, out of usage or signed out to build, run tests or review a fix${able.length ? ` (now: ${able.map(m => `@${m.handle}`).join(', ')})` : ': right now no other AI can, so say that plainly and never name one that can\'t'}.`
    : '';
  return `In the project: ${live.map(line).join('; ')}.${rule}`;
}
