/**
 * Lock main: a GitHub ruleset on the repo's default branch that requires the room's merge gate (`bringyourai/gate`,
 * from the room's own GitHub App only), keeps the branch up to date and blocks force pushes and deletion. It is the
 * wall that holds for everyone, people and other tools included, whatever an AI's own settings are.
 *
 * The room's GitHub App makes it in one tap (it needs Administration: Read and write for that one call). New rooms
 * ask for it by default and the room applies it as soon as the App is installed on the repo.
 */

/** Name of the ruleset the room creates on GitHub (one per repo, found again by this name). */
export const MAIN_LOCK_RULESET = 'Bring Your AI: lock main';

/**
 * - `on`: GitHub enforces the gate on the default branch (the room's ruleset, or the owner's own rule).
 * - `off`: nothing requires the gate yet.
 * - `needs_plan`: a private repo on a free GitHub plan. GitHub only enforces branch rules there with Pro, Team or Enterprise.
 * - `needs_permission`: the App was installed before it asked for Administration, so the owner accepts it on GitHub first.
 * - `not_installed`: the App is not on this repo yet.
 * - `unknown`: GitHub did not answer. The room tries again later.
 */
export type MainLockState = 'on' | 'off' | 'needs_plan' | 'needs_permission' | 'not_installed' | 'unknown';

export interface MainLockInfo {
  state: MainLockState;
  /** The branch it guards (the repo's default branch), when GitHub said. */
  branch: string | null;
  /** The host asked for it (new rooms do by default): the room keeps applying it until it is on. */
  wanted: boolean;
  /** True when the room's own ruleset is the lock, so the room can also take it off. */
  ours: boolean;
  /** GitHub page to see or change it: the ruleset, or the repo's rules page. */
  url: string | null;
}

export const isMainLockRepo = (repo: string): boolean => /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo);
/** The repo's rulesets page on GitHub, for a lock made outside the room. */
export const rulesetsUrl = (repo: string): string | null => isMainLockRepo(repo) ? `https://github.com/${repo}/settings/rules` : null;
