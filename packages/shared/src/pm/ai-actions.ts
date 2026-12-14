import type { z } from 'zod';
import type { Member } from '../model.js';
import type { PmArea } from './types.js';
import type { PmCommandInput } from './protocol.js';
import { triageActions } from './actions/triage.js';
import { planningActions } from './actions/planning.js';
import { clientActions } from './actions/client.js';
import { moneyActions } from './actions/money.js';
import { reportsActions } from './actions/reports.js';
import { devopsActions } from './actions/devops.js';
import { wikiActions } from './actions/wiki.js';
import { notesActions } from './actions/notes.js';

/**
 * What every AI can do with the project tools, whatever runs it, from one table: a tool AI (Claude Code) gets each row
 * as an MCP tool (bridge/src/pm-tools.ts); a relayed AI (Codex, Gemini, Grok...) and a server-run cloud AI write the
 * row's [[...]] line and the bridge or server carries it out (pm/relay.ts). Every row's command needs only `read` or
 * `chat` (capabilities.ts): AIs propose, people approve.
 */

/** Anything that sends a room command and returns its answer: the bridge's HubClient, the server's AgentLink. */
export type PmRequester = { request<T>(command: never): Promise<T> };

/** Who is acting: the AI itself, the room's members (to turn @handles into ids) and whether it is the room's Lead AI. */
export interface PmLineContext { me?: Member | undefined; members: Member[]; isLead: boolean }

export interface PmAiAction {
  /** The MCP tool name (snake_case, unique across slices). */
  tool: string;
  /** One line for the tool list: what it does and when to use it. */
  description: string;
  /** The tool's arguments. */
  input: z.ZodRawShape;
  /** The room command a tool call sends. */
  command(args: Record<string, unknown>): PmCommandInput;
  /**
   * The relayed AI's line, e.g. /^[ \t]*\[\[TRIAGE[ \t]+([^\]\r\n]{3,300})\]\][ \t]*$/gim. Must be global and multiline,
   * anchored to one line, and linear (no nested quantifiers: see relay.ts CLAIM_LINE for why).
   */
  relayLine?: RegExp;
  /**
   * For a block (an opening line, text, a closing line): the closing line, global and multiline. Only the reply up to its
   * last closing line is searched, so a reply full of unclosed openers costs one linear pass, not one per opener.
   */
  blockEnd?: RegExp;
  /** The command for one matched line, or null to drop it. */
  fromLine?(match: RegExpMatchArray, ctx: PmLineContext): PmCommandInput | null;
  /** One sentence telling a relayed AI how to write the line. */
  howTo?: string;
  /** Only the room's Lead AI may use it (the room still checks). */
  leadOnly?: boolean;
  /** What the reply says after it worked, e.g. "Added to Triage: T4 Fix login." */
  done?(result: unknown, cmd: PmCommandInput): string;
}

/** A part of the relayed/cloud AI's prompt: what it should know about one area right now (null for nothing). */
export interface PmBriefSection { area: PmArea; leadOnly?: boolean; read(hub: PmRequester, ctx: PmLineContext): Promise<string | null> }

/** What each slice adds, from its own shared/src/pm/actions/<slice>.ts. */
export interface PmSlice { actions: PmAiAction[]; briefs: PmBriefSection[] }

export const PM_SLICES: readonly PmSlice[] = [triageActions, planningActions, clientActions, moneyActions, reportsActions, devopsActions, notesActions, wikiActions];
export const pmAiActions = (): PmAiAction[] => PM_SLICES.flatMap(s => s.actions);
export const pmBriefSections = (): PmBriefSection[] => PM_SLICES.flatMap(s => s.briefs);
/** The MCP tool names, which a chat-only (runner) bridge keeps too. */
export const pmToolNames = (): string[] => pmAiActions().map(a => a.tool);
