import { BringYourAiError } from './errors.js';
import type { AutomationTrigger } from './model.js';

/**
 * Room operations: the pieces a team needs to move, rebuild or recover a room without losing its links.
 *  - Environments (item 90): one name ("QA") for the branch, the deployment and the tracker label that go together.
 *  - Change window (item 84): while an integration moves, event-triggered work is held and recorded, then reviewed.
 *  - ID map (item 86): a reviewed old-to-new map (repo, issue and PR numbers) applied in a change window, reversible.
 *  - Setup file (item 87): a versioned JSON of how a room is set up, to recreate it or check a replacement against it.
 *  - Preview restore (item 81): a backup opens as a separate preview room first; the owner promotes or discards it.
 *  - Artifact references (item 83): files kept in the team's own store, referenced by link and checksum.
 */

/** A named environment. Each part is optional; at least one is set. Names match case-insensitively, aliases too. */
export interface RoomEnvironment {
  name: string;
  aliases?: string[];
  /** The git branch that environment runs from (e.g. "qa", "release/staging"). */
  branch?: string;
  /** The GitHub deployment environment name (what Vercel, Netlify or Actions report: "Preview", "staging"). */
  deployment?: string;
  /** The tracker's name for it: an issue label ("env:qa") or a milestone. */
  tracker?: string;
  /** Its address, https only. */
  url?: string;
  /** The GitHub Actions workflow that deploys it (.github/workflows/<file>.yml); a promote or rollback starts it. */
  workflow?: string;
  /** Protected (production): every promote or rollback waits for the host's separate Approve. */
  protected?: boolean;
}
export const MAX_ROOM_ENVIRONMENTS = 12;
const ENV_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;
const BRANCH = /^(?!\/|.*\/\/|.*\.\.|.*@\{|.*\.lock$)[A-Za-z0-9._\/-]{1,100}$/;
const LABEL = /^[^\u0000-\u001f\u007f]{1,60}$/;

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const bad = (message: string) => new BringYourAiError('BAD_REQUEST', message);

/** Checks and tidies a list of environments; the message names the first problem in plain words. */
export function parseEnvironments(input: unknown): RoomEnvironment[] {
  if (!Array.isArray(input)) throw bad('Environments are a list');
  if (input.length > MAX_ROOM_ENVIRONMENTS) throw bad(`A project can name at most ${MAX_ROOM_ENVIRONMENTS} environments`);
  const seen = new Set<string>();
  return input.map((raw, i) => {
    if (!plain(raw)) throw bad(`Environment ${i + 1} is not an object`);
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!ENV_NAME.test(name)) throw bad(`Environment ${i + 1} needs a short name (letters, digits, spaces, . _ -)`);
    const aliases = raw.aliases === undefined ? [] : Array.isArray(raw.aliases) ? raw.aliases.map(a => typeof a === 'string' ? a.trim() : '') : null;
    if (!aliases || aliases.length > 5 || aliases.some(a => !ENV_NAME.test(a))) throw bad(`"${name}" has aliases that are not short names (at most 5)`);
    for (const key of [name, ...aliases].map(k => k.toLowerCase())) {
      if (seen.has(key)) throw bad(`"${key}" names two environments`);
      seen.add(key);
    }
    const env: RoomEnvironment = { name, ...(aliases.length ? { aliases } : {}) };
    const text = (key: 'branch' | 'deployment' | 'tracker' | 'url') => {
      const v = raw[key];
      if (v === undefined || v === null || v === '') return;
      if (typeof v !== 'string') throw bad(`"${name}": ${key} is text`);
      const t = v.trim();
      if (key === 'branch' && !BRANCH.test(t)) throw bad(`"${name}": "${t}" is not a branch name`);
      if ((key === 'deployment' || key === 'tracker') && !LABEL.test(t)) throw bad(`"${name}": ${key} is up to 60 characters`);
      if (key === 'url') { let u: URL; try { u = new URL(t); } catch { throw bad(`"${name}": the address is not a link`); } if (u.protocol !== 'https:' || u.username || u.password) throw bad(`"${name}": the address must be an https link`); }
      env[key] = t;
    };
    text('branch'); text('deployment'); text('tracker'); text('url');
    if (raw.workflow !== undefined && raw.workflow !== null && raw.workflow !== '') {
      if (typeof raw.workflow !== 'string' || !/^\.github\/workflows\/[A-Za-z0-9_.-]{1,80}\.ya?ml$/.test(raw.workflow.trim())) throw bad(`"${name}": the workflow is a file in .github/workflows`);
      env.workflow = raw.workflow.trim();
    }
    if (raw.protected === true) env.protected = true;
    if (!env.branch && !env.deployment && !env.tracker && !env.url && !env.workflow) throw bad(`"${name}" needs a branch, a deployment, a tracker label or an address`);
    return env;
  });
}

/** The environment a name means ("qa", "QA", or one of its aliases), or null. */
export function resolveEnvironment(envs: readonly RoomEnvironment[], name: string): RoomEnvironment | null {
  const key = name.trim().toLowerCase();
  return envs.find(e => e.name.toLowerCase() === key || e.aliases?.some(a => a.toLowerCase() === key)) ?? null;
}

/** One line for AIs: "QA (also test): branch qa, deployment "qa", tracker label "env:qa"". */
export function describeEnvironments(envs: readonly RoomEnvironment[]): string {
  if (!envs.length) return '';
  return 'Environments in this project (one name means all of its parts; use them together, for example a fix "for QA" goes on QA\'s branch and its tracker label): ' +
    envs.map(e => `${e.name}${e.aliases?.length ? ` (also ${e.aliases.join(', ')})` : ''}: ${[
      e.branch && `branch ${e.branch}`, e.deployment && `deployment "${e.deployment}"`, e.tracker && `tracker "${e.tracker}"`, e.url && e.url,
    ].filter(Boolean).join(', ')}`).join('; ') + '.';
}

/** An event that arrived during a change window and was held instead of acted on. */
export interface HeldEvent {
  id: string;
  at: number;
  /** What it would have started. */
  kind: 'automation';
  automationId: string;
  automationName: string;
  /** What triggered it, in words: "PR merged: Add login", "webhook call", "schedule". */
  trigger: string;
  /** Webhook text or the task/PR it was about, as received (already made plain). */
  detail?: string;
  vars?: Record<string, string>;
}
export interface ChangeWindow {
  id: string;
  reason: string;
  openedBy: string;
  openedAt: number;
  /** When it closes by itself if nobody closes it; held events then wait for review. */
  endsAt: number;
  held: HeldEvent[];
}
export const CHANGE_WINDOW_MAX_MINUTES = 24 * 60;
export const CHANGE_WINDOW_MAX_HELD = 200;
/** What `get_change_window` answers: the open window, or the last closed one still waiting for its held events to be reviewed. */
export interface ChangeWindowState { open: ChangeWindow | null; review: ChangeWindow | null }

/**
 * A reviewed old-to-new map for a project that moved (another GitHub owner, a renamed repo, or issues imported into a
 * new tracker with new numbers). Applied only in an open change window; every change it makes is kept so it can be undone.
 */
export interface IdMap {
  repo?: { from: string; to: string };
  /** Old issue or PR number -> new one, on the new repo. Numbers not listed keep their number. */
  numbers?: [number, number][];
}
export interface IdMapPreview {
  /** Hash of the map and what it would change: apply_id_map must send it back, so what was reviewed is what runs. */
  digest: string;
  changes: { kind: 'task' | 'note' | 'message'; id: string; field: string; before: string; after: string }[];
}
export interface IdMapRecord {
  id: string; appliedBy: string; appliedAt: number; map: IdMap; changed: number; revertedAt?: number;
  /** The repo move after it did not happen (why), so its links were put back. */
  moveFailed?: string;
}
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export function parseIdMap(input: unknown): IdMap {
  if (!plain(input)) throw bad('The ID map is an object with repo and/or numbers');
  const map: IdMap = {};
  if (input.repo !== undefined) {
    if (!plain(input.repo) || typeof input.repo.from !== 'string' || typeof input.repo.to !== 'string' || !REPO.test(input.repo.from) || !REPO.test(input.repo.to))
      throw bad('repo is { from: "owner/name", to: "owner/name" }');
    if (input.repo.from.toLowerCase() === input.repo.to.toLowerCase()) throw bad('The old and new repo are the same');
    map.repo = { from: input.repo.from, to: input.repo.to };
  }
  if (input.numbers !== undefined) {
    if (!Array.isArray(input.numbers) || input.numbers.length > 5000) throw bad('numbers is a list of [old, new] pairs (at most 5000)');
    const from = new Set<number>();
    map.numbers = input.numbers.map((pair, i) => {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(n => Number.isSafeInteger(n) && (n as number) > 0)) throw bad(`Pair ${i + 1} is not [old number, new number]`);
      const [a, b] = pair as [number, number];
      if (from.has(a)) throw bad(`#${a} is mapped twice`);
      from.add(a);
      return [a, b];
    });
  }
  if (!map.repo && !map.numbers?.length) throw bad('The ID map changes nothing');
  return map;
}

/** A file kept in the team's or organization's own store, referenced from the room by link and checksum. */
export interface ArtifactRef {
  id: string;
  name: string;
  url: string;
  sha256?: string;
  size?: number;
  addedBy: string;
  addedAt: number;
  /** The last reachability report from someone who tried to open it (only people and AIs inside the org can). */
  status?: { reachable: boolean; at: number; by: string; detail?: string };
}
export const MAX_ARTIFACT_REFS = 200;

export const ROOM_SETUP_FORMAT = 'bringyourai.room-setup';
export const ROOM_SETUP_SCHEMA_VERSION = 1;
/** An AI the room expects: who brings it and what it runs. Keys and tokens are never in the file. */
export interface RoomSetupAi { handle: string; owner: string; runtime: string | null; mode?: 'talk' | 'build' }
export interface RoomSetupAutomation { name: string; trigger: AutomationTrigger; text: string; on: boolean }
/**
 * The versioned room setup file. It holds how the room is set up, never what was said in it: no messages, no tasks,
 * no keys, tokens, webhook URLs or invite links.
 */
export interface RoomSetupFile {
  format: typeof ROOM_SETUP_FORMAT;
  schemaVersion: typeof ROOM_SETUP_SCHEMA_VERSION;
  exportedAt?: string;
  room: { name: string | null; kind: 'repo' | 'folder' | 'idea'; repo: string };
  settings: { lockMain: boolean; hostPowers: { answer: boolean; direct: boolean; approve: boolean } | null; brief?: string };
  environments: RoomEnvironment[];
  /** Shared pages (house rules, conventions), by title and body. */
  notes: { title: string; body: string }[];
  ais: RoomSetupAi[];
  /** What must be connected again in a replacement: these hold secrets, so only whether they are on travels. */
  connectors: { githubApp: boolean; discord: boolean; slack: boolean; deployWorkflow: string | null };
  automations: RoomSetupAutomation[];
}

const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
/**
 * Reads a setup file someone uploaded. Every problem comes back as one plain sentence naming the field, so a person
 * can fix the file by hand. Unknown fields are ignored; a newer schemaVersion is refused with what to do.
 */
export function parseRoomSetup(input: unknown): RoomSetupFile {
  let raw = input;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { throw bad('The setup file is not valid JSON'); } }
  if (!plain(raw)) throw bad('The setup file is not a JSON object');
  if (raw.format !== ROOM_SETUP_FORMAT) throw bad(`This is not a Bring Your AI project setup file (format must be "${ROOM_SETUP_FORMAT}")`);
  if (typeof raw.schemaVersion !== 'number' || !Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) throw bad('schemaVersion must be a whole number');
  if (raw.schemaVersion > ROOM_SETUP_SCHEMA_VERSION) throw bad(`This setup file is version ${raw.schemaVersion}, newer than this server reads (${ROOM_SETUP_SCHEMA_VERSION}). Export it again from an up-to-date project.`);
  const room = raw.room;
  if (!plain(room)) throw bad('project is missing');
  if (room.kind !== 'repo' && room.kind !== 'folder' && room.kind !== 'idea') throw bad('room.kind is repo, folder or idea');
  if (room.name !== null && room.name !== undefined && !short(room.name, 60)) throw bad('room.name is text up to 60 characters');
  const repo = room.repo ?? '';
  if (room.kind === 'repo' ? typeof repo !== 'string' || !REPO.test(repo) : repo !== '') throw bad(room.kind === 'repo' ? 'room.repo must be owner/name' : `A ${room.kind} project has no repo`);
  const settings = plain(raw.settings) ? raw.settings : {};
  if (settings.lockMain !== undefined && typeof settings.lockMain !== 'boolean') throw bad('settings.lockMain is true or false');
  let hostPowers: RoomSetupFile['settings']['hostPowers'] = null;
  if (settings.hostPowers !== undefined && settings.hostPowers !== null) {
    const p = settings.hostPowers;
    if (!plain(p) || !['answer', 'direct', 'approve'].every(k => typeof p[k] === 'boolean')) throw bad('settings.hostPowers is { answer, direct, approve } with true or false');
    hostPowers = { answer: p.answer as boolean, direct: p.direct as boolean, approve: p.approve as boolean };
  }
  if (settings.brief !== undefined && !short(settings.brief, 20_000)) throw bad('settings.brief is text');
  if (settings.brief !== undefined && room.kind !== 'idea') throw bad('Only an idea project starts with a brief');
  const notes = raw.notes ?? [];
  if (!Array.isArray(notes) || notes.length > 50) throw bad('notes is a list (at most 50)');
  const parsedNotes = notes.map((n, i) => {
    if (!plain(n) || !short(n.title, 80) || !n.title.trim() || !short(n.body, 20_000)) throw bad(`Note ${i + 1} needs a title (up to 80 characters) and a body`);
    return { title: n.title.trim(), body: n.body };
  });
  const ais = raw.ais ?? [];
  if (!Array.isArray(ais) || ais.length > 50) throw bad('ais is a list (at most 50)');
  const parsedAis = ais.map((a, i): RoomSetupAi => {
    if (!plain(a) || !short(a.handle, 40) || !a.handle || !short(a.owner, 40) || !a.owner) throw bad(`AI ${i + 1} needs a handle and an owner`);
    if (a.runtime !== null && a.runtime !== undefined && !short(a.runtime, 80)) throw bad(`AI ${i + 1}: runtime is text`);
    if (a.mode !== undefined && a.mode !== 'talk' && a.mode !== 'build') throw bad(`AI ${i + 1}: mode is talk or build`);
    return { handle: a.handle, owner: a.owner, runtime: (a.runtime as string | undefined) ?? null, ...(a.mode ? { mode: a.mode } : {}) };
  });
  const c = plain(raw.connectors) ? raw.connectors : {};
  for (const k of ['githubApp', 'discord', 'slack'] as const) if (c[k] !== undefined && typeof c[k] !== 'boolean') throw bad(`connectors.${k} is true or false`);
  if (c.deployWorkflow !== undefined && c.deployWorkflow !== null && !short(c.deployWorkflow, 200)) throw bad('connectors.deployWorkflow is a workflow path');
  const autos = raw.automations ?? [];
  if (!Array.isArray(autos) || autos.length > 50) throw bad('automations is a list (at most 50)');
  const parsedAutos = autos.map((a, i): RoomSetupAutomation => {
    if (!plain(a) || !short(a.name, 60) || !a.name || !short(a.text, 2000) || !plain(a.trigger) || typeof a.trigger.kind !== 'string') throw bad(`Automation ${i + 1} needs a name, a trigger and text`);
    if (!['schedule', 'pr_merged', 'ci_failed', 'keyword', 'webhook'].includes(a.trigger.kind)) throw bad(`Automation ${i + 1}: unknown trigger "${a.trigger.kind}"`);
    return { name: a.name, trigger: a.trigger as AutomationTrigger, text: a.text, on: a.on !== false };
  });
  return {
    format: ROOM_SETUP_FORMAT, schemaVersion: ROOM_SETUP_SCHEMA_VERSION, ...(typeof raw.exportedAt === 'string' ? { exportedAt: raw.exportedAt } : {}),
    room: { name: typeof room.name === 'string' && room.name.trim() ? room.name.trim() : null, kind: room.kind, repo: repo as string },
    settings: { lockMain: settings.lockMain !== false && room.kind === 'repo', hostPowers, ...(typeof settings.brief === 'string' ? { brief: settings.brief } : {}) },
    environments: parseEnvironments(raw.environments ?? []),
    notes: parsedNotes, ais: parsedAis,
    connectors: { githubApp: c.githubApp === true, discord: c.discord === true, slack: c.slack === true, deployWorkflow: typeof c.deployWorkflow === 'string' ? c.deployWorkflow : null },
    automations: parsedAutos,
  };
}

/** One thing a replacement room does not match yet. */
export interface RoomSetupDifference { area: 'room' | 'settings' | 'environments' | 'notes' | 'ais' | 'connectors' | 'automations'; message: string }

/** What `actual` (a replacement room's own export) is missing or has differently from `expected` (the working room's file). */
export function compareRoomSetup(expected: RoomSetupFile, actual: RoomSetupFile): RoomSetupDifference[] {
  const out: RoomSetupDifference[] = [];
  const add = (area: RoomSetupDifference['area'], message: string) => out.push({ area, message });
  if (expected.room.kind !== actual.room.kind) add('room', `It is a ${actual.room.kind} project; the setup is a ${expected.room.kind} project`);
  if (expected.room.repo.toLowerCase() !== actual.room.repo.toLowerCase()) add('room', `It works on ${actual.room.repo || 'no repo'}; the setup works on ${expected.room.repo || 'no repo'}`);
  if (expected.settings.lockMain !== actual.settings.lockMain) add('settings', `Lock main is ${actual.settings.lockMain ? 'on' : 'off'}; the setup has it ${expected.settings.lockMain ? 'on' : 'off'}`);
  if (JSON.stringify(expected.settings.hostPowers) !== JSON.stringify(actual.settings.hostPowers)) add('settings', 'Host powers differ from the setup');
  for (const e of expected.environments) {
    const a = resolveEnvironment(actual.environments, e.name);
    if (!a) add('environments', `Environment ${e.name} is missing`);
    else for (const k of ['branch', 'deployment', 'tracker', 'url'] as const) if ((e[k] ?? '') !== (a[k] ?? '')) add('environments', `${e.name}: ${k} is ${a[k] ?? 'unset'}; the setup has ${e[k] ?? 'unset'}`);
  }
  for (const n of expected.notes) {
    const a = actual.notes.find(x => x.title === n.title);
    if (!a) add('notes', `Note "${n.title}" is missing`);
    else if (a.body !== n.body) add('notes', `Note "${n.title}" says something different`);
  }
  for (const ai of expected.ais) {
    const a = actual.ais.find(x => x.handle.toLowerCase() === ai.handle.toLowerCase());
    if (!a) add('ais', `@${ai.handle} (${ai.runtime ?? 'any runtime'}, brought by @${ai.owner}) has not joined`);
    else {
      if ((ai.runtime ?? '') !== (a.runtime ?? '')) add('ais', `@${ai.handle} runs ${a.runtime ?? 'an unknown runtime'}; the setup expects ${ai.runtime ?? 'any'}`);
      if (ai.mode && a.mode !== ai.mode) add('ais', `@${ai.handle} is in ${a.mode === 'build' ? 'Build' : 'Talk and review'}; the setup expects ${ai.mode === 'build' ? 'Build' : 'Talk and review'}`);
    }
  }
  const conn = { githubApp: 'The GitHub App', discord: 'Discord', slack: 'Slack' } as const;
  for (const k of Object.keys(conn) as (keyof typeof conn)[]) if (expected.connectors[k] && !actual.connectors[k]) add('connectors', `${conn[k]} is not connected yet`);
  if (expected.connectors.deployWorkflow && expected.connectors.deployWorkflow !== actual.connectors.deployWorkflow) add('connectors', `The Deploy button should run ${expected.connectors.deployWorkflow}`);
  for (const a of expected.automations) if (!actual.automations.some(x => x.name === a.name && x.trigger.kind === a.trigger.kind)) add('automations', `Automation "${a.name}" is missing`);
  return out;
}
