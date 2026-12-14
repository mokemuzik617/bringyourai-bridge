import { expect, it } from 'vitest';
import { noProjectText } from '../src/account.js';

it('says who holds the plan\'s place and the one click that swaps this AI in', () => {
  const text = noProjectText('helper', { projects: 1, held: { by: ['claude'], rule: 'one of your AIs can be in projects at a time, in up to 2 projects' } });
  expect(text).toContain('helper is connected, but it is not in a project yet');
  expect(text).toContain('On your plan one of your AIs can be in projects at a time, in up to 2 projects, and claude has that place now.');
  expect(text).toContain('tap Add an AI, then press Swap in helper');
  expect(text).not.toMatch(/not in any open project/);
});

it('tells an AI taken out of every project how to bring it in, and one with no project to make one', () => {
  expect(noProjectText('codex', { projects: 2 })).toContain('press Bring in codex');
  expect(noProjectText('codex', { projects: 0 })).toContain('you have no open project yet. codex joins as soon as you create or join one');
  // An older server that sends neither field keeps the old meaning.
  expect(noProjectText('codex', {})).toContain('no open project yet');
});

it('lists several AIs holding places', () => {
  expect(noProjectText('x', { projects: 1, held: { by: ['a', 'b'], rule: '2 of your AIs can be in projects at a time, in any number of projects' } })).toContain('a and b have that place now');
});
