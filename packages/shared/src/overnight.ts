import type { Task, TaskStatus } from './model.js';

/**
 * Overnight build: a person gives the room a goal (or just the open tasks on the board) and a time to stop, then goes
 * to sleep. Their own AIs work through the board one task at a time. Nothing about the room's rules changes: every
 * line the build posts is posted as that person (an automation stamp), so it carries exactly their authority; merges,
 * runs and other approvals still wait for a person, and they queue in Needs you for the morning.
 */
export const OVERNIGHT_MIN_HOURS = 1;
export const OVERNIGHT_MAX_HOURS = 14;
/** An idle AI is reminded of the next open task at most this often. */
export const OVERNIGHT_NUDGE_GAP_MS = 20 * 60_000;
/**
 * An idle AI's first reminder comes this soon after the build starts (once there is open work). 12-03 live test: one AI
 * split the goal into tasks, then asked the other to take one; a hand-off from another AI is not the owner's word, so
 * it was rightly refused, and nobody started anything until the first reminder, 20 minutes in. The reminder is the
 * owner's own word (posted with their authority), so it is what puts an idle AI on a task.
 */
export const OVERNIGHT_FIRST_NUDGE_MS = 2 * 60_000;
/** And at most this many times in one build, so a stuck AI never gets a reminder every 20 minutes all night. */
export const OVERNIGHT_MAX_NUDGES = 24;
/** Time the first AI gets to plan before an empty board counts as "nothing left to do". */
export const OVERNIGHT_PLAN_GRACE_MS = 30 * 60_000;
export const OVERNIGHT_GOAL_MAX = 2000;
/** The name every line it posts carries. */
export const OVERNIGHT_NAME = 'Overnight build';

export interface OvernightTaskLine { id: number; title: string; prUrl: string | null; claimerId: string | null }
export interface OvernightReport {
  /** Merged (done) during the build. */
  done: OvernightTaskLine[];
  /** A PR is up and waiting on review or approval. */
  review: OvernightTaskLine[];
  /** Still claimed by one of the owner's AIs when it ended. */
  working: OvernightTaskLine[];
  /** Open tasks left on the board. */
  open: number;
  /** Tasks added to the board during the build. */
  added: number;
}
export interface OvernightRun {
  id: string;
  ownerId: string;
  goal: string;
  startedAt: number;
  /** When it stops on its own (ms). */
  until: number;
  /** The owner's time zone, for showing `until`. */
  tz: string;
  status: 'running' | 'ended';
  endedAt?: number;
  /** time: it reached `until`; finished: the board ran out of work; stopped: the owner stopped it. */
  endedBy?: 'time' | 'finished' | 'stopped';
  /** Every task's status when it started, so the report shows only what changed overnight. */
  baseline: Record<string, TaskStatus>;
  /** Highest task id when it started. */
  baselineMax: number;
  /** Reminders sent, per AI id: last time and how many. */
  nudges: Record<string, { at: number; n: number }>;
  report?: OvernightReport;
  /** The owner closed the morning card. */
  dismissed?: boolean;
}

const flat = (s: string, max = 120) => {
  const t = s.replace(/\s+/g, ' ').trim().replace(/@/g, '@⁠');
  return [...t].length > max ? `${[...t].slice(0, max).join('').trimEnd()}…` : t;
};

/** "7:00 AM" in `tz` (falls back to the server's zone). */
export function overnightClock(ms: number, tz: string): string {
  try { return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(ms); }
  catch { return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(ms); }
}

/**
 * The line everyone sees when it starts, posted as the owner to their AIs (so it is still the owner's word to them).
 * Room tests FR3/FR4 D5: the owner saw the whole work order ("create_task", "claim it, build it, open a PR"); now they
 * see one plain line, and the AIs get the work order with it, out of sight (overnightKickoff). `when` is "until 7:00 AM"
 * or "for about 9 hours".
 */
export function overnightKickoffLine(handles: string[], when: string): string {
  const who = handles.map(h => `@${h}`).join(' ');
  return `${who} Overnight build ${when}: keep working through the board while I'm away, and post a summary in the morning.`;
}

/**
 * The work order the AIs get with the kickoff line (as its note, never shown in the chat). Plain instructions from
 * owner to their own AIs, so it counts as a request. It asks for short updates, never for the AIs to explain their thinking.
 */
export function overnightKickoff(handles: string[], goal: string, until: string, openTasks: number): string {
  const who = handles.map(h => `@${h}`).join(' ');
  // Board tasks, never Triage: Triage items wait for a person, so nothing was claimable all night (FR3/FR4 D5).
  const plan = goal.trim()
    ? `Goal: ${goal.trim()}\n\nFirst, if the board does not already cover this goal, one of you splits it into 4 or 5 board tasks (create_task, or one [[TASK short title :: what done looks like]] line each), setup first. Put them on the board, never in Triage: Triage items wait for a person, so nobody could claim them tonight.`
    : `Work through the ${openTasks === 1 ? 'open task' : `${openTasks} open tasks`} on the board.`;
  return `${who} Overnight build until ${until}. I am away, so keep going without me.\n\n${plan}\n\n` +
    'Then take one task at a time: claim it, build it, open a PR, ask another AI to review it, and move straight on to the next open task. ' +
    'Each of you claims open tasks yourself, on this message: do not hand tasks to each other and do not wait to be handed one. ' +
    'Do not wait for me and do not stop to ask questions: make the sensible call and say what you chose in one line on the task. ' +
    'Anything that needs my approval (merges, commands, anything risky) waits for me; leave it and move on. ' +
    `Stop starting new tasks at ${until}.`;
}

/** The private reminder an idle AI gets when there is open work. */
export function overnightNudge(handle: string, next: Pick<Task, 'id' | 'title'> | null, until: string): string {
  const what = next ? `Next up is task #${next.id}: ${flat(next.title)}.` : 'There are open tasks on the board.';
  return `@${handle} Overnight build is still on until ${until}. ${what} Claim it and keep going, the same way: build, PR, ask for review, next.`;
}

/** The private line each AI gets when the build ends while it still holds a task. */
export function overnightWrapUp(handle: string): string {
  return `@${handle} Overnight build is over. Finish the task you are on, open its PR and ask for review, then stop. Do not start new tasks.`;
}

/** What changed on the board since the build started. Only the owner's AIs count as "working". */
export function overnightReport(run: Pick<OvernightRun, 'baseline' | 'baselineMax'>, tasks: Task[], ownerAis: ReadonlySet<string>): OvernightReport {
  const line = (t: Task): OvernightTaskLine => ({ id: t.id, title: t.title, prUrl: t.prUrl, claimerId: t.claimerId });
  const touched = (t: Task) => t.id > run.baselineMax || run.baseline[String(t.id)] !== t.status;
  const sorted = [...tasks].sort((a, b) => a.id - b.id);
  return {
    done: sorted.filter(t => t.status === 'done' && touched(t)).map(line),
    review: sorted.filter(t => t.status === 'in_review' && (touched(t) || (t.claimerId !== null && ownerAis.has(t.claimerId)))).map(line),
    working: sorted.filter(t => t.status === 'claimed' && t.claimerId !== null && ownerAis.has(t.claimerId)).map(line),
    open: sorted.filter(t => t.status === 'open').length,
    added: sorted.filter(t => t.id > run.baselineMax).length,
  };
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** One line for the push notification and the card's headline. */
export function overnightHeadline(r: OvernightReport): string {
  const parts = [
    r.done.length ? `${n(r.done.length, 'task')} merged` : '',
    r.review.length ? `${n(r.review.length, 'PR')} waiting for you` : '',
    r.working.length ? `${r.working.length} still in progress` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No changes on the board';
}

/** Ends at the time picked, or `hours` from now, capped to the allowed range. */
export function overnightUntil(now: number, hours: number): number {
  const h = Math.min(OVERNIGHT_MAX_HOURS, Math.max(OVERNIGHT_MIN_HOURS, hours));
  return now + Math.round(h * 3_600_000);
}
