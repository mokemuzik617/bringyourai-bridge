import { z } from 'zod';
import { PM_MAX_SPRINT_TASKS, PM_NOTE_CHARS, PM_TITLE_CHARS } from '../../limits.js';
import { pmDataLine } from '../text.js';
import { readRow } from './read.js';
import type { PmAiAction, PmBriefSection, PmSlice } from '../ai-actions.js';
import type { PmCommandInput } from '../protocol.js';
import { PM_HEALTH_LABEL, addDays, parseHealth, parseTaskRefs, type PmProjectList, type PmSprintBoard } from '../planning.js';

/**
 * S2 Planning: sprint_propose / [[SPRINT name :: #1 #2 #3 :: goal]] and project_update / [[UPDATE project :: at risk :: text]].
 * AIs propose sprints and post project health; only a person (the host) approves a sprint.
 */

const SPRINT_DAYS = 14;
const today = () => new Date().toISOString().slice(0, 10);
const clip = (s: string, n: number) => s.trim().slice(0, n);

const sprintPropose: PmAiAction = /* @__PURE__ */ (() => ({
  tool: 'sprint_propose',
  description: 'Propose a sprint: a name, a goal and the task numbers it covers (two weeks from today unless you give days). The host approves it on Roadmap. Leave out AIs that are out of usage.',
  input: {
    name: z.string().min(1).max(PM_TITLE_CHARS), goal: z.string().max(PM_NOTE_CHARS).optional(),
    taskIds: z.array(z.number().int().positive()).max(PM_MAX_SPRINT_TASKS),
    startDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), endDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    plan: z.string().max(4_000).optional(),
  },
  command(args) {
    const startDay = typeof args.startDay === 'string' ? args.startDay : today();
    const endDay = typeof args.endDay === 'string' ? args.endDay : addDays(startDay, SPRINT_DAYS - 1);
    return {
      type: 'pm_sprint_propose', name: String(args.name ?? ''), goal: String(args.goal ?? ''),
      taskIds: Array.isArray(args.taskIds) ? (args.taskIds as number[]) : [], startDay, endDay,
      ...(typeof args.plan === 'string' && args.plan ? { plan: args.plan } : {}),
    };
  },
  // Name, then task refs, then an optional goal. Each part is one bounded character class: linear on any input.
  relayLine: /^[ \t]*\[\[SPRINT[ \t]([^\]\r\n:]{1,120})::([^\]\r\n:]{0,400})(?:::([^\]\r\n]{0,500}))?\]\][ \t]*$/gim,
  fromLine(m) {
    const name = clip(m[1] ?? '', PM_TITLE_CHARS);
    const taskIds = parseTaskRefs(m[2] ?? '').slice(0, PM_MAX_SPRINT_TASKS);
    if (!name || !taskIds.length) return null;
    const startDay = today();
    return { type: 'pm_sprint_propose', name, goal: clip(m[3] ?? '', PM_NOTE_CHARS), taskIds, startDay, endDay: addDays(startDay, SPRINT_DAYS - 1) };
  },
  howTo: 'To propose a two-week sprint, write [[SPRINT name :: #1 #2 #3 :: goal]] (the host approves it; skip AIs that are out of usage).',
  done: (_r, cmd) => `${(cmd as { name: string }).name} is waiting for the host to approve it on Roadmap.`,
}))();

const projectUpdate: PmAiAction = /* @__PURE__ */ (() => ({
  tool: 'project_update',
  description: "Post a milestone's health (on track, at risk or off track) with one or two sentences on why.",
  input: { project: z.string().min(1).max(PM_TITLE_CHARS), health: z.enum(['on_track', 'at_risk', 'off_track']), text: z.string().min(1).max(PM_NOTE_CHARS) },
  command(args): PmCommandInput {
    const project = String(args.project ?? '');
    const ref = /^\d{1,9}$/.test(project) ? { projectId: Number(project) } : { projectName: project };
    return { type: 'pm_project_update_add', ...ref, health: args.health as 'on_track', text: String(args.text ?? '') };
  },
  relayLine: /^[ \t]*\[\[UPDATE[ \t]([^\]\r\n:]{1,120})::([^\]\r\n:]{1,30})::([^\]\r\n]{1,2000})\]\][ \t]*$/gim,
  fromLine(m) {
    const projectName = clip(m[1] ?? '', PM_TITLE_CHARS), health = parseHealth(m[2] ?? ''), text = clip(m[3] ?? '', PM_NOTE_CHARS);
    if (!projectName || !health || !text) return null;
    return { type: 'pm_project_update_add', projectName, health, text };
  },
  howTo: "To post a milestone's health, write [[UPDATE milestone name :: on track | at risk | off track :: why]].",
  done: (_r, cmd) => `Posted a ${PM_HEALTH_LABEL[(cmd as { health: 'on_track' }).health].toLowerCase()} update.`,
}))();

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const sprintBrief: PmBriefSection = {
  area: 'sprints',
  async read(hub) {
    const b = await hub.request<PmSprintBoard>({ type: 'pm_sprint_list' } as never);
    const lines: string[] = [];
    if (b.active) {
      const p = b.active.progress;
      lines.push(`- Active sprint: ${pmDataLine(b.active.name, 120)} (${fmtDay(b.active.startDay)} to ${fmtDay(b.active.endDay)}): ${p.done} of ${p.total} done, ${p.review} in review.`
        + `${b.active.goal ? ` Goal: ${pmDataLine(b.active.goal, 300)}.` : ''} Tasks: ${b.active.taskIds.map(id => `#${id}`).join(' ') || 'none'}.`);
    } else lines.push('- No sprint is active.');
    for (const s of b.sprints.filter(x => x.status === 'proposed').slice(0, 3)) {
      lines.push(`- ${pmDataLine(s.name, 120)} (proposed, waiting for the host): ${s.taskIds.map(id => `#${id}`).join(' ')}.`);
    }
    return lines.join('\n');
  },
};
const awayBrief: PmBriefSection = {
  area: 'sprints', leadOnly: true,
  async read(hub) {
    const b = await hub.request<PmSprintBoard>({ type: 'pm_sprint_list' } as never);
    if (!b.away.length) return null;
    return b.away.map(a => `- ${pmDataLine(a.name, 80)} is out of usage until ${new Date(a.until).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}; do not plan sprint work for it.`).join('\n');
  },
};
const projectsBrief: PmBriefSection = {
  area: 'projects',
  async read(hub) {
    const { projects } = await hub.request<PmProjectList>({ type: 'pm_project_list' } as never);
    const live = projects.filter(p => p.status !== 'done').slice(0, 8);
    if (!live.length) return null;
    return live.map(p => `- Milestone ${pmDataLine(p.name, 120)}: ${p.latest ? PM_HEALTH_LABEL[p.latest.health] : 'No update yet'}, ${p.done} of ${p.tasks} tasks done${p.endDay ? `, due ${fmtDay(p.endDay)}` : ''}.`).join('\n');
  },
};

const sprintList = /* @__PURE__ */ readRow('sprint_list', 'List sprints: the active one with its tasks and progress, proposals waiting for the host, and which AIs are out of usage.', 'pm_sprint_list');

export const planningActions: PmSlice = { actions: [sprintPropose, projectUpdate, sprintList], briefs: [sprintBrief, awayBrief, projectsBrief] };
