import { expect, it, vi } from 'vitest';
import { installCli, NPM_CLIS } from '../src/agents.js';

// Trent (12-08) and other new users stopped at "Codex CLI is not installed ... run this line again". The setup line now
// installs the maker's own package itself, once, in the window the person pasted the line into.
it('installs a missing CLI with npm, then reports it ready', () => {
  let installed = false;
  const spawnSync = vi.fn((cmd: string) => { if (cmd.startsWith('npm install -g')) installed = true; return { status: 0 }; });
  const out: string[] = [];
  expect(installCli('codex', { spawnSync } as never, t => out.push(t), () => installed)).toBe(true);
  expect(spawnSync).toHaveBeenCalledWith('npm install -g @openai/codex', [], expect.objectContaining({ shell: true, stdio: 'inherit' }));
  expect(out.join('')).toMatch(/not on this computer yet.*installed/s);
});

it('does nothing when the CLI is already there, and says no when the install did not take', () => {
  const spawnSync = vi.fn(() => ({ status: 1 }));
  expect(installCli('claude-code', { spawnSync } as never, () => {}, () => true)).toBe(true);
  expect(spawnSync).not.toHaveBeenCalled();
  expect(installCli('gemini', { spawnSync } as never, () => {}, () => false)).toBe(false);
  expect(spawnSync).toHaveBeenCalledWith('npm install -g @google/gemini-cli', [], expect.anything());
});

it('only knows the makers\' own packages, never something from the line', () => {
  expect(Object.values(NPM_CLIS).map(c => c.pkg)).toEqual(['@anthropic-ai/claude-code', '@openai/codex', '@google/gemini-cli']);
  const spawnSync = vi.fn();
  expect(installCli('custom', { spawnSync } as never, () => {}, () => false)).toBe(false);
  expect(spawnSync).not.toHaveBeenCalled();
});
