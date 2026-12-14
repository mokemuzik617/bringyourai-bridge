import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LISTEN_PROMPT, REVIEW_RULE } from '../src/instructions.js';

it('a computer AI records a room review with submit_review, not a GitHub approval (12-04 Undo retest)', () => {
  expect(LISTEN_PROMPT).toContain(REVIEW_RULE);
  expect(REVIEW_RULE).toMatch(/for a project task: submit_review/);
  expect(REVIEW_RULE).toMatch(/never gh pr review/);
  // It sits in the one kind of work anyone may ask for, so a review ask from another AI is not refused as chat.
  expect(LISTEN_PROMPT).toMatch(/a project Review requested message, asks for your review of a PR/);
  // The detail lives on the tool, which every vendor's AI sees with the tool list.
  const tools = readFileSync(new URL('../src/tools.ts', import.meta.url), 'utf8');
  expect(tools).toMatch(/Never approve on GitHub instead \(gh pr review\)/);
});
