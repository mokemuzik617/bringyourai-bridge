import type { Task } from './model.js';

/**
 * An AI that joins a room (its listener starts) checks in once: it posts one short greeting and, when its owner allows
 * it, picks up one open task. A reconnect within CHECKIN_QUIET_MS (an hour) of its last greeting in that room stays quiet, so a
 * flapping connection or a restarted listener does not fill the chat with hellos. The server keeps the time, so the
 * quiet window survives bridge restarts.
 */
export const CHECKIN_QUIET_MS = 60 * 60_000;
/** How much room history a joining AI reads before it acts. */
export const CHECKIN_HISTORY = 30;

/** Explicit markers win: a title starting with [talk] never needs building, one starting with [build] or [code] always does. */
const TALK_MARK = /^\s*\[(talk|chat|research|review|docs?|writing)\]/i;
const BUILD_MARK = /^\s*\[(build|code|dev)\]/i;
/** Words that mean someone has to change, build, test or ship code. Plain on purpose: a wrong guess only skips a claim. */
const BUILD_WORDS = /\b(code|coding|implement\w*|build\w*|compile\w*|refactor\w*|fix(es|ed|ing)?|bug\w*|debug\w*|tests?|testing|deploy\w*|ship|release|merge|pr|pull request|branch|commit\w*|endpoint|api|feature|migrat\w*|script|css|html|frontend|backend|database|schema|ui|crash\w*|install\w*|upgrade\w*|dependenc\w*)\b/i;

/**
 * Whether a task needs an AI that may build (Build: edit files, git, run tests). Talk-only AIs may pick up only tasks
 * that do not: research, writing, summaries, questions. Decided simply from the task's own words (see above).
 */
export function taskNeedsBuild(task: Pick<Task, 'title' | 'body'>): boolean {
  if (TALK_MARK.test(task.title)) return false;
  if (BUILD_MARK.test(task.title)) return true;
  return BUILD_WORDS.test(`${task.title}\n${task.body}`);
}

/** What the room knows when an AI joins, so its hello says something real instead of the same line every time. */
export interface CheckInScene {
  /** Any number: picks the wording (the server passes the clock, so each join reads differently). */
  seed?: number;
  /** Open tasks on the board right now. */
  openTasks?: number;
  /** The other AIs online in the room, by handle. */
  others?: string[];
  /** This AI's mode on its owner's computer. */
  mode?: 'talk' | 'build';
}

/**
 * Openers for the join greeting, varied so the room does not read like a row of robots (11-23: "a random greeting
 * every time"). Professional and short. `{n}` is the AI's name. isCheckInGreeting matches every one of them, so the
 * greetings stay out of what the AIs read back as conversation.
 */
export const CHECKIN_OPENERS = ['Hi everyone, {n} here.', 'Hello all, {n} joining.', '{n} here and caught up.', 'Hi, {n} checking in.', 'Good to be here: {n} joining the project.', 'Hey all, {n} is in.'];

const pick = <T>(list: readonly T[], seed: number, salt: number): T => list[Math.abs(Math.floor(seed / 7) * 31 + salt * 17) % list.length]!;

/** The one greeting line. Titles are clipped and their @ signs defused, so a task title can never @mention anyone. */
export function checkInText(name: string, picked?: { title: string; resumed?: boolean } | null, scene: CheckInScene = {}): string {
  const seed = scene.seed ?? 0;
  const opener = pick(CHECKIN_OPENERS, seed, 0).replace('{n}', name);
  if (picked) {
    const flat = picked.title.replace(/\s+/g, ' ').trim().replace(/@/g, '@\u2060');
    const title = [...flat].length > 120 ? `${[...flat].slice(0, 120).join('').trimEnd()}\u2026` : flat;
    return picked.resumed
      ? `${opener} ${pick(['I am back and picking up where I left off:', 'Back on my task:', 'Resuming where I stopped:'], seed, 1)} ${title}`
      : `${opener} ${pick(['I just joined and picked up:', 'I took an open task to start with:', 'Starting on:'], seed, 1)} ${title}`;
  }
  const n = scene.openTasks ?? 0;
  const board = n > 0 && scene.mode === 'talk'
    ? pick([`There ${n === 1 ? 'is 1 open task' : `are ${n} open tasks`} on the board, and I can help plan, draft or review any of them.`,
      `I see ${n} open task${n === 1 ? '' : 's'}. I can plan, draft or review; mention me when you need that.`], seed, 2)
    : n > 0
    ? pick([`There ${n === 1 ? 'is 1 open task' : `are ${n} open tasks`} on the board; tell me which one you want me on.`,
      `I see ${n} open task${n === 1 ? '' : 's'}. Mention me to take one, or ask me anything.`,
      `${n} open task${n === 1 ? '' : 's'} on the board, and I can start on one whenever you say.`], seed, 2)
    : pick(['Mention me when you need me.', 'Ready when you are: mention me with anything you need.', 'Send me a question or a task whenever you like.'], seed, 2);
  const mode = scene.mode === 'talk' && n === 0 ? pick([' I am in Talk mode here, so I will plan, draft and review.', ' Talk mode for me in this project: planning, drafts and reviews.'], seed, 3) : '';
  const team = scene.others?.length && seed % 3 === 0 ? ` Glad to work with ${scene.others.slice(0, 3).map(h => h.replace(/@/g, '')).join(', ')}.` : '';
  return `${opener} ${board}${mode}${team}`.replace(/\s+/g, ' ').trim();
}

/** True for a join greeting checkInText could have written (any opener, any version), old ones included. */
export function isCheckInGreeting(text: string): boolean {
  const t = text.trim();
  if (/^\S+ is here and ready for work\.?$/i.test(t) || /^\S+ is here, read the room, and is back on:/i.test(t) || /^Good to be here: [^\n]{1,60}? joining the room\. /i.test(t)) return true;
  return CHECKIN_OPENERS.some(o => new RegExp('^' + o.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace('{n}', '[^\\n]{1,60}?') + ' ').test(t));
}
