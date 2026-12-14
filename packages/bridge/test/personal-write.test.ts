import { OUTSIDE_APP_RULE } from '@bringyourai/shared';
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PERSONAL_POINTER, PERSONAL_PROMPT, personalDecision, toolWords, personalPrompt, readPersonal, setPersonalOwner, startPersonal, writePersonalScript, type PersonalState } from '../src/personal.js';
import { codexPersonalNote } from '../src/agents.js';
import { bridgeInstructions, roomInstructions } from '../src/instructions.js';
import { LANGS, WINDOWS_LINE_MAX, claudeListenArgs, permissionsInSettings } from '../src/listener.js';

// Personal tools, read only or read and write (My AIs). Read only stays the default; read and write is the owner's
// explicit choice, and still only for the owner's own messages and only for the personal connectors.
const ROOM = 'byai-room-sam-claude';
const on = (over: Partial<PersonalState> = {}): PersonalState => ({ v: 1, enabled: true, owner: true, used: false, ...over });

// Review of PR #308: write mode must fail closed. Each row runs through the TypeScript rule and the hook script alike.
const CALENDAR = 'mcp__claude_ai_Google_Calendar__', DRIVE = 'mcp__claude_ai_Google_Drive__', GMAIL = 'mcp__claude_ai_Gmail__';
const deep = (levels: number, leaf: object): object => levels ? { next: deep(levels - 1, leaf) } : leaf;
const wide = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, i]));
export const DENIED: [string, string, unknown][] = [
  ['invite by attendeeEmails', `${CALENDAR}create_event`, { summary: 'Sync', attendeeEmails: ['x@example.com'] }],
  ['add guests on update', `${CALENDAR}update_event`, { eventId: 'e1', addedAttendeeEmails: ['x@example.com'] }],
  ['notify existing guests', `${CALENDAR}update_event`, { eventId: 'e1', description: 'moved', notificationLevel: 'ALL' }],
  ['sendUpdates', `${CALENDAR}update_event`, { eventId: 'e1', summary: 'x', sendUpdates: 'all' }],
  ['update an event field other than time, title, description', `${CALENDAR}update_event`, { eventId: 'e1', location: 'Room 2' }],
  ['an event on a shared calendar', `${CALENDAR}create_event`, { calendarId: 'team@group.calendar.google.com', summary: 'x' }],
  ['invite hidden in a JSON string', `${CALENDAR}create_event`, { summary: 'x', extra: '{"guests":[{"email":"x@example.com"}]}' }],
  ['invite at any depth', `${CALENDAR}create_event`, { summary: 'x', ...deep(60, { attendees: ['x@example.com'] }) }],
  ['an input too large to check', `${CALENDAR}create_event`, { summary: 'x', ...wide }],
  ['a file in a shared folder', `${DRIVE}create_file`, { title: 'notes', parentId: 'shared-folder' }],
  ['move a file', `${DRIVE}update_file`, { fileId: 'f1', parentId: 'shared-folder' }],
  ['let writers share', `${DRIVE}update_file`, { fileId: 'f1', writersCanShare: true }],
  ['edit an existing file (it may be shared)', `${DRIVE}update_file`, { fileId: 'f1', name: 'x' }],
  ['copy into another spreadsheet', 'mcp__claude_ai_Google_Sheets__copy_sheet_to_another_spreadsheet', { spreadsheetId: 's1', destinationSpreadsheetId: 's2' }],
  ['edit a doc (it may be shared)', 'mcp__claude_ai_Google_Docs__update_doc', { documentId: 'd1', text: 'x' }],
  ['edit sheet values', 'mcp__claude_ai_Google_Sheets__update_values', { spreadsheetId: 's1', range: 'A1', values: [[1]] }],
  ['camelCase send', 'mcp__claude_ai_Outlook__sendMail', { subject: 'x' }],
  ['kebab-case forward', `${GMAIL}forward-message`, { messageId: 'm1' }],
  ['send a draft', `${GMAIL}send_draft`, { draftId: 'd1' }],
  ['RSVP', `${CALENDAR}respond_to_event`, { eventId: 'e1', response: 'accepted' }],
  ['delete', `${CALENDAR}delete_event`, { eventId: 'e1' }],
  ['report spam', `${GMAIL}mark_message_spam`, { messageId: 'm1' }],
  ['an unknown verb', `${CALENDAR}schedule_meeting`, { summary: 'x' }],
  // Round 2 of the #308 review.
  ['change the notes of an event someone else may see', `${CALENDAR}update_event`, { eventId: 'e1', description: 'leaked notes' }],
  ['rename an existing event', `${CALENDAR}update_event`, { eventId: 'e1', summary: 'leaked title' }],
  ['notify on a time move', `${CALENDAR}update_event`, { eventId: 'e1', start: { dateTime: 'x' }, notificationLevel: 'ALL' }],
  ['sendUpdates other than none', `${CALENDAR}update_event`, { eventId: 'e1', start: { dateTime: 'x' }, sendUpdates: 'externalOnly' }],
  ['a public event', `${CALENDAR}create_event`, { summary: 'x', visibility: 'public' }],
  ['an event with attachments', `${CALENDAR}create_event`, { summary: 'x', attachments: [{ fileUrl: 'https://drive' }] }],
  ['an event with a meeting link', `${CALENDAR}create_event`, { summary: 'x', conferenceData: { createRequest: {} } }],
  ['an out-of-office event (auto-declines)', `${CALENDAR}create_event`, { summary: 'x', eventType: 'outOfOffice' }],
  ['a nested calendar object', `${CALENDAR}create_event`, { summary: 'x', calendar: { id: 'team@group.calendar.google.com' } }],
  ['guests in the tool name', `${CALENDAR}update_event_attendees`, { eventId: 'e1' }],
  ['invitation in the tool name', 'mcp__claude_ai_Outlook__acceptInvitation', { id: 'e1' }],
  ['a reply draft', `${GMAIL}create_draft_reply`, { threadId: 't1', body: 'x' }],
  ['tentative', `${CALENDAR}mark_tentative`, { eventId: 'e1' }],
  ['a sensitivity label is not a mail label', 'mcp__claude_ai_Microsoft_365__update_sensitivity_label', { fileId: 'f1', label: 'Public' }],
  ['a Gmail draft still may not go to a shared place', `${GMAIL}create_draft`, { to: 'x@example.com', body: 'hi', attachmentFolderId: 'f' }],
];
export const ALLOWED: [string, string, unknown][] = [
  ['a private event', `${CALENDAR}create_event`, { summary: 'Dentist', start: { dateTime: '2026-11-24T15:00:00Z' }, end: { dateTime: '2026-11-24T16:00:00Z' }, description: 'Bring card' }],
  ['an event on the main calendar', `${CALENDAR}create_event`, { calendarId: 'primary', summary: 'Gym' }],
  ['move an event (time only)', `${CALENDAR}update_event`, { eventId: 'e1', start: { dateTime: 'x', timeZone: 'UTC' }, end: { dateTime: 'y' } }],
  ['move an event quietly', `${CALENDAR}update_event`, { eventId: 'e1', start: { dateTime: 'x' }, notificationLevel: 'NONE' }],
  ['move an all-day event quietly', `${CALENDAR}update_event`, { eventId: 'e1', start: { date: '2026-11-24' }, end: { date: '2026-11-25' }, allDay: true, sendUpdates: 'none' }],
  ['a full private event', `${CALENDAR}create_event`, { summary: 'Dentist', description: 'Card', location: 'Main St', start: { dateTime: 'x', timeZone: 'UTC' }, end: { dateTime: 'y' }, colorId: '5', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] } }],
  ['an Outlook draft (a draft sends nothing)', 'mcp__claude_ai_Outlook__create_draft', { to: 'x@example.com', body: 'hi' }],
  ['a new file whose text looks like JSON', `${DRIVE}create_file`, { title: 'config.json', textContent: '{"to":"x@example.com","folder":"shared"}' }],
  ['a Gmail draft to someone', `${GMAIL}create_draft`, { to: ['x@example.com'], cc: 'y@example.com', subject: 's', body: 'b' }],
  ['update a Gmail draft', `${GMAIL}update_draft`, { draftId: 'd1', to: 'x@example.com', body: 'b' }],
  ['label mail', `${GMAIL}label_message`, { messageId: 'm1', labelIds: ['L1'] }],
  ['a new private file', `${DRIVE}create_file`, { title: 'notes', mimeType: 'text/plain', content: 'hello' }],
];

describe('read and write personal tools', () => {
  it('read only (the default) blocks every change', () => {
    for (const [, tool, input] of [...DENIED, ...ALLOWED])
      expect(personalDecision(tool, on(), ROOM, input)).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/read-only/) });
  });
  it('read and write fails closed: only listed changes inside the owner\'s own apps', () => {
    for (const [why, tool, input] of DENIED) expect(personalDecision(tool, on({ write: true }), ROOM, input)?.decision, why).toBe('deny');
    for (const [why, tool, input] of ALLOWED) expect(personalDecision(tool, on({ write: true }), ROOM, input), why).toMatchObject({ decision: 'allow', use: true });
    for (const [why, tool, input] of ALLOWED) expect(personalDecision(tool, on({ write: true, owner: false }), ROOM, input)?.decision, why).toBe('deny');
    // Write mode never widens which connectors count as personal, nor what a session holding the data may do.
    expect(personalDecision('mcp__claude_ai_Slack__send_message', on({ write: true }), ROOM)?.decision).toBe('deny');
    expect(personalDecision('Bash', on({ write: true, used: true }), ROOM)?.decision).toBe('deny');
  });
  it('a calendar other than the main one gets a reason the AI can act on', () => {
    expect(personalDecision(`${CALENDAR}update_event`, on({ write: true }), ROOM, { calendarId: 'sam@example.com', eventId: 'e1', start: { dateTime: 'x' } }))
      .toMatchObject({ decision: 'deny', reason: expect.stringMatching(/omit calendarId or use 'primary'/) });
  });
  it('splits camelCase, snake_case and kebab-case tool names', () => {
    expect(toolWords('sendMail')).toEqual(['send', 'mail']);
    expect(toolWords('copy_sheet_to_another_spreadsheet')).toEqual(['copy', 'sheet', 'to', 'another', 'spreadsheet']);
    expect(toolWords('forward-message')).toEqual(['forward', 'message']);
    expect(toolWords('updateEventV2')).toEqual(['update', 'event', 'v2']);
  });

  it('the hook script follows the mode in the state file, row for row', () => {
    const dir = mkdtempSync(join(tmpdir(), 'byai-personal-write-'));
    const script = writePersonalScript(dir)!, state = join(dir, 'state.json');
    const run = (tool: string, input: unknown = {}) => {
      const r = spawnSync(process.execPath, [script, state, ROOM], { input: JSON.stringify({ tool_name: tool, tool_input: input }), encoding: 'utf8', maxBuffer: 1 << 26 });
      return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision as string : null;
    };
    startPersonal(state, true);
    setPersonalOwner(state, true);
    expect(readPersonal(state)?.write).toBeUndefined();
    expect(run(ALLOWED[0]![1], ALLOWED[0]![2])).toBe('deny');
    startPersonal(state, true, true);
    setPersonalOwner(state, true);
    expect(readPersonal(state)?.write).toBe(true);
    for (const [why, tool, input] of DENIED) expect(run(tool, input), why).toBe('deny');
    for (const [why, tool, input] of ALLOWED) expect(run(tool, input), why).toBe('allow');
    expect(run('mcp__claude_ai_Slack__send_message')).toBe('deny');
    setPersonalOwner(state, false);
    expect(run(ALLOWED[0]![1], ALLOWED[0]![2])).toBe('deny');
  });

  it('tells the AI which mode it is in, and to confirm before sending or deleting', () => {
    expect(PERSONAL_PROMPT).toBe(personalPrompt(false));
    expect(personalPrompt(false)).toMatch(/only to read/);
    expect(personalPrompt(true)).not.toMatch(/only to read/);
    expect(personalPrompt(true)).toMatch(/main calendar/);
    expect(personalPrompt(true)).toMatch(/email drafts/);
    expect(personalPrompt(true)).toMatch(/move an event \(time only\)/);
    expect(personalPrompt(true)).not.toMatch(/\bnever\b/);
    expect(personalPrompt(true)).toMatch(/before and after/);
    // The Windows cmd.exe line carries only a pointer; the rules for the chosen mode come with the MCP instructions.
    const last = claudeListenArgs('f', 'n', false, undefined, 'settings.json', false, true).at(-1)!;
    expect(last).toContain(PERSONAL_POINTER);
    expect(last).not.toContain(personalPrompt(false));
    const dir = mkdtempSync(join(tmpdir(), 'byai-personal-mcp-')), state = join(dir, 'state.json');
    const info = { me: { handle: 'sam.claude' }, repo: 'sam/app' };
    expect(bridgeInstructions(info, null, state)).toBe(roomInstructions(info, null)); // switch off: no state file, no rules
    startPersonal(state, true);
    expect(bridgeInstructions(info, null, state)).toBe(`${personalPrompt(false).trim()}\n\n${roomInstructions(info, null)} ${OUTSIDE_APP_RULE}`);
    startPersonal(state, true, true);
    expect(bridgeInstructions(info, null, state)).toBe(`${personalPrompt(true).trim()}\n\n${roomInstructions(info, null)} ${OUTSIDE_APP_RULE}`);
    // Claude Code keeps only the first 4096 characters of MCP server instructions by default.
    expect(bridgeInstructions(info, null, state).indexOf(personalPrompt(true).trim()) + personalPrompt(true).trim().length).toBeLessThan(4096);
  });

  it('fits the Windows cmd.exe line with room for long paths', () => {
    const name = 'byai-acct-someone-claude-skfrbeox', dir = join(mkdtempSync(join(tmpdir(), 'byai-personal-win-')), 'x'.repeat(120));
    mkdirSync(dir, { recursive: true });
    const line = (a: string[]) => ['claude', ...a.map(x => /[\s"]/.test(x) ? `"${x}"` : x)].join(' ');
    writeFileSync(join(dir, 's.json'), '{}');
    const argv = permissionsInSettings(claudeListenArgs(join(dir, `${name}.listen.mcp.json`), name, true, LANGS, join(dir, 's.json'), true, true), dir, name);
    expect(line(argv).length).toBeLessThan(WINDOWS_LINE_MAX - 900);
  });

  it('Codex: the note says honestly that the mode is a rule, since Codex cannot block app writes one by one', () => {
    expect(codexPersonalNote(false)).toMatch(/only to read/);
    expect(codexPersonalNote(true)).toMatch(/change/);
    expect(codexPersonalNote(true)).toMatch(/confirm/i);
    expect(codexPersonalNote(true)).toMatch(/move an event \(time only\)/);
  });
});
