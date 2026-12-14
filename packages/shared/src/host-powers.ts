/**
 * Host powers: what a room's host may do with guests' AIs, set by the host when they create the room (and later in
 * the room). Each one reaches a guest's AI only after that AI's owner allows it in the room, because the AI runs on
 * the owner's computer with the owner's permissions. The host's own AIs are theirs anyway.
 * - answer:  the host's reply to an AI's message counts as its owner's answer.
 * - direct:  any message the host sends counts as an instruction from the AI's owner (the host can put it to work).
 * - approve: the host's yes counts as the owner's yes on approvals and merges.
 */
export interface HostPowers { answer: boolean; direct: boolean; approve: boolean }
export type HostPower = keyof HostPowers;
export const HOST_POWERS: readonly HostPower[] = ['answer', 'direct', 'approve'];
export const NO_HOST_POWERS: HostPowers = { answer: false, direct: false, approve: false };

/** Plain-words labels, the same everywhere they show (create room, room settings, the guest's prompt). */
export const HOST_POWER_TEXT: Record<HostPower, { label: string; guest: string; detail: string }> = {
  answer: { label: 'Answer AI questions', guest: 'answer your AIs\' questions', detail: 'Your reply to any AI\'s question counts as its owner\'s answer.' },
  direct: { label: 'Direct any AI', guest: 'give your AIs work', detail: 'Your messages count as the owner\'s, so you can put any AI to work.' },
  approve: { label: 'Approve for owners', guest: 'approve their actions and merges', detail: 'Your yes counts as the owner\'s yes on approvals and merges.' },
};

/** Reads a `{ answer?, direct?, approve? }` object: unknown keys are ignored, anything not exactly `true` is off. */
export function parseHostPowers(value: unknown): HostPowers | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  for (const k of HOST_POWERS) if (k in v && typeof v[k] !== 'boolean') return null;
  return { answer: v.answer === true, direct: v.direct === true, approve: v.approve === true };
}

export const anyHostPower = (p: HostPowers | null | undefined): boolean => !!p && HOST_POWERS.some(k => p[k]);
