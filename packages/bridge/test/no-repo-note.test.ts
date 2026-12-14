import { expect, it } from 'vitest';
import { noRepoNote } from '../src/workspace.js';
import { claudeListenArgs } from '../src/listener.js';
import { LISTEN_PROMPT } from '../src/instructions.js';

it('tells a Build AI what is missing and how to start the repo, instead of forbidding it (seen live 11-23: every AI said "I can\'t")', () => {
  const note = noRepoNote('moe/landing-page', true, '/home/moe/BringYourAI/landing-page');
  expect(note).toContain('linked to the GitHub repo moe/landing-page, but this computer has no copy of it');
  expect(note).toContain('Your working folder is /home/moe/BringYourAI/landing-page');
  expect(note).not.toMatch(/Do not try to clone, create or find it/);
  expect(note).toContain('gh repo view moe/landing-page');
  expect(note).toContain('gh repo create moe/landing-page --private --source . --push');
  expect(note).toMatch(/install the Bring Your AI app on the repo/);
  expect(note).toMatch(/plan, write and review in chat/);
});

it('tells a read-only AI not to create it, and to point at who can', () => {
  const note = noRepoNote('moe/landing-page');
  expect(note).toMatch(/read-only here, so do not try to create it/);
  expect(note).not.toContain('gh repo create');
  expect(note).toMatch(/an AI in this project that can build/);
  expect(note).not.toContain('working folder');
  // Rides in Claude Code's listen prompt (a cmd.exe argument on Windows): plain ASCII, no cmd metacharacters.
  expect(noRepoNote('moe/landing-page', true)).toMatch(/^[\x20-\x7e]+$/);
  expect(noRepoNote('moe/landing-page', true)).not.toMatch(/[&|<>^%"`]/);
});

it('Claude Code gets the note after its listen prompt only when there is one', () => {
  const note = noRepoNote('moe/landing-page');
  expect(claudeListenArgs('f.json', 'byai-x', false).at(-1)).toBe(LISTEN_PROMPT);
  expect(claudeListenArgs('f.json', 'byai-x', false, undefined, null, false, false, [], note).at(-1)).toBe(`${LISTEN_PROMPT} ${note}`);
});
