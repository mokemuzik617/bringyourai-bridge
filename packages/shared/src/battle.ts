/**
 * Battle mode: two AIs build the same feature side by side, each on its own task, branch and PR. The person who
 * started it (or the host) picks the winner with one tap; the winner's PR goes on to review and merge as usual, and the
 * other AI is asked to close its PR. Kept by the room server; everyone in the room sees every battle.
 */
export interface BattleSide { aiId: string; taskId: number }
export type BattleStatus = 'running' | 'decided' | 'cancelled';
export interface Battle {
  id: string;
  title: string;
  body: string;
  createdBy: string;
  createdAt: number;
  sides: [BattleSide, BattleSide];
  status: BattleStatus;
  /** 0 or 1, once decided. */
  winner?: 0 | 1;
  decidedAt?: number;
}

export const BATTLE_TITLE_MAX = 120;
export const BATTLE_BODY_MAX = 4000;
/** Rooms keep their newest battles; older ones fall off the list (their tasks stay). */
export const MAX_BATTLES = 30;

/** The text both AIs get on their task, so each knows it is racing and must not peek. */
export function battleTaskBody(body: string, rival: string, rivalTask: number): string {
  return [
    body.trim(),
    '',
    `Battle mode: @${rival} is building this same feature in task #${rivalTask}. Build your own version on your own branch and open your own PR. Do not read, copy or wait for the other branch. A person picks the winner, so make it work and keep the change clean.`,
  ].join('\n').trim();
}
export function battleKickoff(title: string, a: string, b: string): string {
  return `Battle: @${a} vs @${b}. Same feature, two builds: "${title}". Each of you has your own task and your own PR. I pick the winner.`;
}
export function battleVerdict(title: string, winner: string, loser: string, loserPr: string | null): string {
  return `@${winner} wins the battle "${title}". @${loser}, thanks: close your PR${loserPr ? ` (${loserPr})` : ''} without merging and drop your task. @${winner}, carry on to review and merge.`;
}
/** The losing side's task is closed with this in front of its title, so nothing mistakes it for merged work. */
export const LOST_BATTLE_PREFIX = 'Lost battle: ';
