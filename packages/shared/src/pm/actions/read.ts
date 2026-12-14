import type { z } from 'zod';
import type { PmAiAction } from '../ai-actions.js';
import type { PmCommandInput } from '../protocol.js';

/**
 * A read-only tool for tool-calling AIs (Claude Code): it sends one read command and returns the room's answer, so the
 * AI can learn the IDs its brief-less session needs. No relay line: relayed and cloud AIs get the same state in their
 * brief. Like every row it needs only `read`, so a chat-only bridge keeps it.
 */
export const readRow = (tool: string, description: string, type: PmCommandInput['type'], input: z.ZodRawShape = {}, pick: (args: Record<string, unknown>) => object = () => ({})): PmAiAction =>
  ({ tool, description, input, command: args => ({ type, ...pick(args) }) as PmCommandInput });
