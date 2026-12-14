import { expect, it } from 'vitest';
import { DEFAULT_TASK_PM } from '@bringyourai/shared';
import type { Member, Task, TaskPm } from '@bringyourai/shared';
import { tasksBrief } from '../src/relay.js';

/** Richer tasks for relayed AIs: priority and due day ride on each line, the most urgent open work comes first, and Backlog stays out of reach. */
const member = (over: Partial<Member>): Member => ({ id: 'x', kind: 'human', role: 'host', displayName: 'Moe', handle: 'moe', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0, ...over });
const moe = member({ id: 'm' });
const bot = member({ id: 'b', kind: 'ai', role: 'guest', handle: 'moe.grok', ownerId: 'm', runtime: 'grok' });
const info = { me: bot, members: [moe, bot] };
const pm = (over: Partial<TaskPm>): TaskPm => ({ ...DEFAULT_TASK_PM, ...over });
const task = (id: number, title: string, over: Partial<Task> = {}): Task => ({ id, title, body: '', status: 'open', claimerId: null, branch: null, prUrl: null, headSha: null, ci: 'none' as never, createdBy: 'm', ...over });

it('shows priority and due day, puts urgent open work first and leaves Backlog out', () => {
  const tasks = [
    task(1, 'Gallery page', { pm: pm({ priority: 'medium' }) }),
    task(2, 'Booking form', { pm: pm({ priority: 'urgent', dueDay: '2026-12-09' }) }),
    task(3, 'Someday idea', { pm: pm({ stage: 'backlog', priority: 'high' }) }),
    task(4, 'Plain'),
  ];
  const brief = tasksBrief(tasks, info, 'build');
  expect(brief).toContain('- #2 Booking form (open, urgent, due 2026-12-09)\n- #1 Gallery page (open, medium)\n- #4 Plain (open)');
  expect(brief).not.toContain('Someday idea');
  expect(brief).toContain('1 more in the Backlog');
});
