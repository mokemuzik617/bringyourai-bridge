import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { COMMAND_CAPABILITY } from '@bringyourai/shared';
import type { PmAiAction } from '@bringyourai/shared';
import { PM_SLICES } from '@bringyourai/shared';
import { PM_CHAT_TOOLS, pmToolSummaries, registerPmTools } from '../src/pm-tools.js';

const row: PmAiAction = {
  tool: 'pm_test_triage_add', description: 'Adds a triage item.', input: { title: z.string() },
  command: args => ({ type: 'pm_triage_add', title: String(args.title) }),
};
const leadRow: PmAiAction = { ...row, tool: 'pm_test_sort', leadOnly: true, command: () => ({ type: 'pm_triage_sort', items: [] }) };

// The slices' own rows are set aside so each case sees only its test rows, then put back.
const rows = PM_SLICES[0]!.actions as PmAiAction[];
let kept: PmAiAction[] = [];
beforeEach(() => { kept = rows.splice(0); });
afterEach(() => { rows.splice(0, rows.length, ...kept); });

describe('PM tools on the bridge', () => {
  it('registers one tool per action row and sends its command', async () => {
    (PM_SLICES[0]!.actions as PmAiAction[]).push(row, leadRow);
    const tools: { name: string; fn: (args: unknown, signal: AbortSignal) => Promise<unknown>; description?: string | undefined }[] = [];
    const sent: unknown[] = [];
    registerPmTools((name, _schema, fn, description) => tools.push({ name, fn, description }), { request: async cmd => { sent.push(cmd); return { ok: true }; } });
    // Slices' own rows register too; these two are the test's.
    const mine = tools.filter(t => t.name.startsWith('pm_test_'));
    expect(mine.map(t => t.name)).toEqual(['pm_test_triage_add', 'pm_test_sort']);
    expect(mine[1]!.description).toMatch(/Lead AI/);
    expect(await mine[0]!.fn({ title: 'Fix login' }, new AbortController().signal)).toEqual({ ok: true });
    expect(sent).toEqual([{ type: 'pm_triage_add', title: 'Fix login' }]);
    expect(pmToolSummaries()).toMatchObject({ pm_test_triage_add: 'Adds a triage item.', pm_test_sort: 'Adds a triage item.' });
  });

  it('every row is kept on a chat-only bridge and sends a command an AI may send', () => {
    // PM_CHAT_TOOLS is the table's tool names when the bridge loaded (no rows yet in the foundation).
    for (const name of PM_CHAT_TOOLS) expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
    for (const a of [...kept, ...PM_SLICES.flatMap(slice => slice.actions)]) {
      const cap = COMMAND_CAPABILITY[a.command({}).type];
      expect(cap === 'read' || cap === 'chat', a.tool).toBe(true);
    }
  });
});

describe('project_state on the bridge', () => {
  it('gives a tool AI the same project state a relayed AI gets in its brief, for that AI', async () => {
    rows.splice(0, rows.length, ...kept);
    const tools: { name: string; fn: (args: unknown, signal: AbortSignal) => Promise<unknown> }[] = [];
    const me = { id: 'ai1', kind: 'ai', handle: 'lead', displayName: 'Lead', online: true, role: 'guest', lead: true };
    const request = async (cmd: { type: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me] };
      if (cmd.type === 'pm_triage_list') return [{ id: 3, source: 'form', title: 'Menu prices', reporterLabel: 'Ana', priority: null, suggestedTakerId: null, status: 'new' }];
      throw new Error('not here');
    };
    registerPmTools((name, _schema, fn) => tools.push({ name, fn }), { request: request as never });
    const state = tools.find(t => t.name === 'project_state');
    expect(state).toBeDefined();
    expect(PM_CHAT_TOOLS).toContain('project_state');
    expect(pmToolSummaries().project_state).toMatch(/state/i);
    const text = await state!.fn({}, new AbortController().signal);
    expect(text).toMatch(/#T3 "Menu prices"/);
    expect(text).not.toMatch(/Project actions:/);
  });
});
