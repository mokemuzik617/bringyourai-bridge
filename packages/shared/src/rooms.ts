import type { HostPowers } from './host-powers.js';
import { INVITE_SECRET_MAX_LENGTH, INVITE_SECRET_MIN_LENGTH, REPO_NAME_MAX_LENGTH, REPO_OWNER_MAX_LENGTH } from './limits.js';

/**
 * Create-room contract (PROVISIONAL, web-side proposal pending the multi-room server card).
 * `POST /api/rooms` with `CreateRoomRequest`; success returns `CreateRoomResponse` where `installUrl`
 * is the server-built GitHub App installation handoff for exactly this repo. No credential is returned.
 */
/** `inviteSecret` is optional: without it the server generates one, which hosts share through the room's Invite button. */
/** `name` is optional: up to 60 characters; left out, the room shows its repository. */
/** `hostPowers` is optional: what the host may do with guests' AIs (all off when left out); see host-powers. */
/** `template` is optional: a built-in or Team template ID. A Team template can be pinned to its displayed `templateRevision`. */
/**
 * A folder room (`kind: 'folder'`) has no GitHub repo: it shares one folder from the host's computer,
 * and files leave it only after the host checks the list. It needs a `name` (there is no repo to show) and `repo` is left out (stored as '').
 * Everyone's AIs can join: guests work on their own copy of the shared folder and send proposals (see folder.ts).
 */
export const ROOM_BRIEF_MAX_CHARS = 2000;
export const ROOM_CHECKPOINT_FIELD_MAX_CHARS = 2000;
export const ROOM_CHECKPOINT_MAX_SOURCES = 8;
export type RoomKind = 'repo' | 'folder' | 'idea';
/** Idea rooms use the room itself for conversation, source files and AI outputs. */
export interface CreateRoomRequest { repo?: string; kind?: RoomKind; name?: string; brief?: string; inviteSecret?: string; hostPowers?: HostPowers; template?: string; sourceTeamId?: string; templateRevision?: number; /** Omit to use the account default. Null creates a personal room. */ teamId?: string | null; /** Start from this GitHub issue in `repo`: it becomes the first task. */ issue?: number; /** Lock main on GitHub once the App is installed (see main-lock.ts). Repo rooms only; left out means yes. */ lockMain?: boolean }
export interface OutputRevision { fileId: string; seriesId: string; version: number }
export interface ProjectFile { id: string; name: string; messageId: number; authorId: string; revision?: OutputRevision }
export interface RoomSummary { id: string; repo: string; kind?: 'idea' }
export interface CreateRoomResponse { room: RoomSummary; installUrl: string; /** True when the GitHub App is already installed on the repo, so there is nothing to install (installUrl is then empty). */ appInstalled?: boolean; /** Same-origin `/r/<id>/host/<secret>` link that signs the creator into the room as host. */ hostUrl?: string }

export interface RoomRepoTarget { id: number; repo: string; private: boolean }
export interface RoomRepoPreview extends RoomRepoTarget { approval: string }

/** A room with no repo is a folder room (see CreateRoomRequest). */
export const isFolderRoom = (room: { repo: string }): boolean => room.repo === '';
/** What a room works on, in words for a card or a hint: its repo, or that it lives in a folder on its owner's computer. */
export const roomPlace = (room: { repo: string; kind?: RoomKind }): string => room.repo || (room.kind === 'idea' ? 'Idea project' : 'Shared folder');

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))*$/;
const NAME = /^[A-Za-z0-9._-]+$/;

/** `owner/name` per GitHub's naming rules; returns the trimmed repo or null. */
export function parseRepoFullName(input: string): string | null {
  const value = input.trim();
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts as [string, string];
  if (!owner || owner.length > REPO_OWNER_MAX_LENGTH || !OWNER.test(owner)) return null;
  if (!name || name.length > REPO_NAME_MAX_LENGTH || !NAME.test(name) || name === '.' || name === '..') return null;
  return `${owner}/${name}`;
}

/** Reads a GitHub link, a clone address, or a repository name copied from a checkout. */
export function parseGitHubRepoLink(input: string): string | null {
  const value = input.trim().replace(/^git\+/, '');
  const direct = parseRepoFullName(value.replace(/\.git$/, ''));
  if (direct) return direct;
  const link = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+)(?:[/?#].*)?$/i.exec(value)
    ?? /^git@github\.com:([^/\s]+)\/([^/\s]+?)$/i.exec(value);
  return link ? parseRepoFullName(`${link[1]}/${link[2]!.replace(/\.git$/, '')}`) : null;
}

/** Accepts a literal `owner/name` or a GitHub link and returns the room API's repository identifier. */
export function parseGitHubRepoInput(input: string): string | null {
  return parseRepoFullName(input) ?? parseGitHubRepoLink(input);
}

/** Printable ASCII, no whitespace, bounded length. Never trimmed: the secret is used exactly as typed. */
export function isValidInviteSecret(secret: string): boolean {
  return secret.length >= INVITE_SECRET_MIN_LENGTH && secret.length <= INVITE_SECRET_MAX_LENGTH && /^[\x21-\x7e]+$/.test(secret);
}

export const TEAM_CLIENT_INVITE_PREFIX = 'team-client-';
export const isTeamClientInviteSecret = (secret: string): boolean => /^team-client-[A-Za-z0-9_-]{43}$/.test(secret);

export const CLIENT_INVITE_MESSAGES = {
  expired: 'This invitation has expired. Ask the project host for a new link.',
  revoked: 'The project host revoked this invitation. Ask them for a new link.',
  wrong_account: 'This invitation is for a different GitHub account. Sign in with the account the host invited.',
  unavailable: 'This invitation is unavailable. Ask the project host for a new link.',
} as const;
export type ClientInviteStatus = 'active' | keyof typeof CLIENT_INVITE_MESSAGES;

/** An address as a page may show it to someone holding only the link: first letter, dots, then the domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}
/** The wrong-account copy for a client invite sent to an email address (CLIENT_INVITE_MESSAGES.wrong_account is GitHub's). */
export const clientInviteWrongEmail = (email: string): string => `This invite is for ${maskEmail(email)}. Sign in with that email.`;

const GITHUB_APP_INSTALL_PATH = /^\/apps\/[A-Za-z0-9-]+(\/installations\/new)?\/?$/;

/** Only an https GitHub App link on github.com naming an app slug (`/apps/<slug>[/installations/new]`) is an acceptable installation handoff. */
export function isGitHubInstallUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com' && u.username === '' && u.password === '' && u.port === '' && GITHUB_APP_INSTALL_PATH.test(u.pathname);
  } catch { return false; }
}
