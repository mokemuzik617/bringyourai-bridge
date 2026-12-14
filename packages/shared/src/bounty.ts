/**
 * Bug bounty mode: the host invites outside people (and their AIs) to hunt for bugs in the room's repo. It changes no
 * safety rule: the sandbox still runs every command, and nothing merges without the host's own approval, as in any
 * room. What it adds is a brief everyone (AIs included) can read, and a board of who found and fixed what.
 */
export const BOUNTY_BRIEF_MAX = 1000;
/** A task counts as a bug report when its title starts like this ("Bug: …", "bug - …", "[bug] …"). */
export const isBugTitle = (title: string) => /^\s*(\[bug\]|bug\b)/i.test(title);

export interface BountyHunter { memberId: string; bugsFiled: number; fixesMerged: number }
export interface BountyStatus {
  on: boolean;
  brief: string;
  since: number | null;
  /** Guests (and their AIs, counted under them) since bounty mode went on, most fixes first. */
  hunters: BountyHunter[];
}

export const DEFAULT_BOUNTY_BRIEF = 'Find real bugs in this repo. File each one as a task titled "Bug: …" with steps to reproduce, then fix it in a pull request if you can. Every change runs in the sandbox, and nothing merges unless the host approves it.';
