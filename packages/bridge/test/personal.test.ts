import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PERSONAL_POINTER, PERSONAL_PROMPT, markPersonalUsed, personalDecision, readPersonal, setPersonalOwner, startPersonal, writePersonalScript, type PersonalState } from '../src/personal.js';
import { steerSettings } from '../src/steer.js';
import { claudeListenArgs } from '../src/listener.js';

const ROOM = 'byai-room-sam-claude';
const on = (over: Partial<PersonalState> = {}): PersonalState => ({ v: 1, enabled: true, owner: true, used: false, ...over });
const CAL = 'mcp__claude_ai_Google_Calendar__list_events';

describe('personal tools rule', () => {
  it('does nothing when the switch is off', () => {
    expect(personalDecision(CAL, null, ROOM)).toBeNull();
    expect(personalDecision(CAL, on({ enabled: false }), ROOM)).toBeNull();
    expect(personalDecision('Bash', on({ enabled: false, used: true }), ROOM)).toBeNull();
  });
  it('reads for the owner only, and never writes', () => {
    expect(personalDecision(CAL, on(), ROOM)).toMatchObject({ decision: 'allow', use: true });
    expect(personalDecision('mcp__claude_ai_Gmail__search_threads', on(), ROOM)?.decision).toBe('allow');
    expect(personalDecision('mcp__claude_ai_Google_Drive_925d63f8__read_file_content', on(), ROOM)?.decision).toBe('allow');
    expect(personalDecision('mcp__claude_ai_Slack__search_messages', on(), ROOM)?.decision).toBe('deny');
    expect(personalDecision(CAL, on({ owner: false }), ROOM)).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/only your owner/) });
    for (const write of ['mcp__claude_ai_Google_Calendar__create_event', 'mcp__claude_ai_Gmail__send_message', 'mcp__claude_ai_Google_Drive__trash_file', 'mcp__claude_ai_Gmail__create_draft'])
      expect(personalDecision(write, on(), ROOM)).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/read-only/) });
  });
  it('once personal data was read, keeps it in: only room reads, waits and the reply', () => {
    const held = on({ used: true });
    for (const tool of ['Bash', 'Write', 'Edit', 'WebFetch', 'mcp__github__create_issue', `mcp__${ROOM}__create_task`, `mcp__${ROOM}__delegate_task`, `mcp__${ROOM}__update_task`, 'Skill'])
      expect(personalDecision(tool, held, ROOM)?.decision).toBe('deny');
    for (const tool of [`mcp__${ROOM}__send_message`, `mcp__${ROOM}__wait_for_messages`, `mcp__${ROOM}__read_recent`, 'ToolSearch'])
      expect(personalDecision(tool, held, ROOM)).toBeNull();
    // Another room server with a similar name does not count as this AI's room.
    expect(personalDecision(`mcp__${ROOM}x__send_message`, held, ROOM)?.decision).toBe('deny');
  });
});

describe('owner notes room tool', () => {
  const NOTES_TOOL = `mcp__${ROOM}__read_owner_notes`;
  it('is a personal tool: the owner\'s batch only, and using it holds the session', () => {
    expect(personalDecision(NOTES_TOOL, null, ROOM)).toBeNull();
    expect(personalDecision(NOTES_TOOL, on(), ROOM)).toMatchObject({ decision: 'allow', use: true });
    expect(personalDecision(NOTES_TOOL, on({ owner: false }), ROOM)).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/only your owner/) });
    expect(personalDecision(`mcp__other__read_owner_notes`, on({ used: true }), ROOM)?.decision).toBe('deny');
    expect(PERSONAL_PROMPT).toMatch(/read_owner_notes/);
  });
  it('the hook script holds it to the owner and records the use', () => {
    const dir = mkdtempSync(join(tmpdir(), 'byai-personal-notes-'));
    const script = writePersonalScript(dir)!, state = join(dir, 'state.json');
    const run = (tool: string) => {
      const r = spawnSync(process.execPath, [script, state, ROOM], { input: JSON.stringify({ tool_name: tool, tool_input: {} }), encoding: 'utf8' });
      return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision as string : null;
    };
    startPersonal(state, false);
    expect(run(NOTES_TOOL)).toBe('deny'); // switch off: the tool is not even listed, and the hook refuses it too
    startPersonal(state, true);
    expect(run(NOTES_TOOL)).toBe('deny');
    setPersonalOwner(state, true);
    expect(readPersonal(state)?.used).toBe(false);
    expect(run(NOTES_TOOL)).toBe('allow');
    expect(readPersonal(state)?.used).toBe(true);
    expect(run('Bash')).toBe('deny');
  });
});

describe('personal tools hook script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'byai-personal-'));
  const script = writePersonalScript(dir)!;
  const state = join(dir, 'state.json');
  const run = (tool: string) => {
    const r = spawnSync(process.execPath, [script, state, ROOM], { input: JSON.stringify({ tool_name: tool, tool_input: {} }), encoding: 'utf8' });
    expect(r.status).toBe(0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput as { permissionDecision: string; permissionDecisionReason: string } : null;
  };
  it('matches the TypeScript rule and records the first use', () => {
    startPersonal(state, true);
    expect(run(CAL)).toMatchObject({ permissionDecision: 'deny' }); // a fresh session: no owner batch yet
    setPersonalOwner(state, true);
    expect(run('Bash')).toBeNull();
    expect(run('mcp__claude_ai_Gmail__send_message')).toMatchObject({ permissionDecision: 'deny' });
    expect(readPersonal(state)?.used).toBe(false);
    expect(run(CAL)).toMatchObject({ permissionDecision: 'allow' });
    expect(readPersonal(state)?.used).toBe(true);
    expect(run('Bash')).toMatchObject({ permissionDecision: 'deny' });
    expect(run(`mcp__${ROOM}__send_message`)).toBeNull();
    expect(run('ToolSearch')).toBeNull();
    // The next batch is from someone else: personal tools are off again, and the session is still holding the data.
    setPersonalOwner(state, false);
    expect(run(CAL)).toMatchObject({ permissionDecision: 'deny' });
    expect(run('WebFetch')).toMatchObject({ permissionDecision: 'deny' });
  });
  it('fails closed: torn state, unreadable input, other connectors, MCP resource readers', () => {
    writeFileSync(state, '{not json');
    expect(run(CAL)).toMatchObject({ permissionDecision: 'deny' });
    expect(run('Bash')).toBeNull(); // the switch reads as off: nothing else changes
    startPersonal(state, true); setPersonalOwner(state, true);
    expect(run('mcp__claude_ai_Web_Fetch__fetch')).toMatchObject({ permissionDecision: 'deny' });
    expect(run('mcp__claude_ai_Higgsfield_AI__list_workspaces')).toMatchObject({ permissionDecision: 'deny' });
    expect(run('ReadMcpResourceTool')).toMatchObject({ permissionDecision: 'deny' });
    const bad = spawnSync(process.execPath, [script, state, ROOM], { input: 'not json', encoding: 'utf8' });
    expect(JSON.parse(bad.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(readPersonal(state)?.used).toBe(false);
    // Two reads at once both pass; the used marker is created once and stays.
    expect(run(CAL)).toMatchObject({ permissionDecision: 'allow' });
    markPersonalUsed(state);
    expect(run('mcp__claude_ai_Gmail__search_threads')).toMatchObject({ permissionDecision: 'allow' });
    // The bridge rewriting the owner flag can no longer undo the used mark.
    setPersonalOwner(state, true);
    expect(readPersonal(state)?.used).toBe(true);
    startPersonal(state, false);
    expect(readPersonal(state)).toBeNull();
  });
  it('is wired into the listener settings and prompt', () => {
    const settings = steerSettings('/usr/bin/node', '/x/steer-hook.mjs', '/x/steer.json', undefined, { script: script, file: state, room: ROOM });
    expect(settings.hooks.PreToolUse?.[0]).toMatchObject({ matcher: '*' });
    expect(settings.hooks.PreToolUse?.[0]?.hooks[0]?.command).toContain(ROOM);
    const withHook = claudeListenArgs('/x/cfg.json', ROOM, false, [], '/x/settings.json', false, true);
    expect(withHook.at(-1)).toContain(PERSONAL_POINTER);
    // Without settings there is no hook, so personal tools stay off and the prompt does not mention them.
    expect(claudeListenArgs('/x/cfg.json', ROOM, false, [], null, false, true).at(-1)).not.toContain(PERSONAL_POINTER);
    expect(readFileSync(script, 'utf8')).toContain('Bring Your AI');
  });
});
