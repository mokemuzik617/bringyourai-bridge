import type { PmEnvPromotion, PmExpiry, PmIncident, PmLaunchCheck, PmMonitor, PmShotSet, PmVaultEntry } from './types.js';

/**
 * S6 DevOps and site: what the Environments, Pipeline, Site health and Launch check pages read. Types and small pure
 * helpers only; the room server fills them (host/src/session/pm/environments.ts, pipeline.ts, health.ts, launch-check.ts).
 */

/** One environment as the Environments page shows it. */
export interface PmEnvView {
  name: string;
  url: string | null;
  branch: string | null;
  /** The workflow a promote or rollback starts: the environment's own, else the room's deploy workflow. */
  workflow: string | null;
  /** Protected: even the host's own request waits for a separate Approve. */
  protected: boolean;
  /** The commit it runs, when the room knows (its last promote or rollback, or the last live deploy). */
  currentSha: string | null;
  currentAt: number | null;
  /** The workflow declares a `sha` input, so it can deploy an earlier commit (Rollback). Null: not known. */
  rollback: boolean | null;
}
/** A merged commit a rollback can go back to. */
export interface PmMergeRef { sha: string; taskId: number; title: string; ts: number }
/** pm_env_list. */
export interface PmEnvironments {
  envs: PmEnvView[];
  promotions: PmEnvPromotion[];
  merges: PmMergeRef[];
  /** The viewer is the host (only the host approves or declines). */
  canDecide: boolean;
  /** The room can start GitHub workflows (a repo room with the GitHub App). */
  canDispatch: boolean;
}

export type PmPipelineState = 'done' | 'running' | 'failed' | 'waiting' | 'skipped';
export interface PmPipelineStep { id: 'work' | 'checks' | 'tests' | 'review' | 'approval' | 'merge' | 'preview' | 'live'; label: string; state: PmPipelineState; detail: string; url?: string | null }
export interface PmPipelineRow { taskId: number; title: string; status: string; steps: PmPipelineStep[]; updatedAt: number | null }
/** pm_pipeline: one row per task in flight (or the one asked for). */
export interface PmPipeline { rows: PmPipelineRow[] }

/** pm_health. */
export interface PmHealthView {
  /** `expiry`: the domain and SSL watch's last answer for the address, or null before its first check. */
  monitors: (PmMonitor & { uptimePct: number | null; expiry: PmExpiry | null })[];
  incidents: PmIncident[];
  /** The last launch check's page weight and time to first byte, when there is one. */
  page: { url: string; bytes: number | null; ttfbMs: number | null; runAt: number } | null;
  /** The server pings monitors (uptime checks switched on); otherwise only Check now works. */
  pinger: boolean;
  /** The error-intake token, for the host only (the page builds the link). */
  intakeToken: string | null;
  canEdit: boolean;
}

/** Days before a certificate or domain runs out when Site health starts warning (and again at each later mark). */
export const PM_EXPIRY_WARN_DAYS = [30, 14, 7] as const;
/** Whole days from `now` until `at` (negative once it has passed). */
export const pmDaysLeft = (at: number, now: number): number => Math.floor((at - now) / 86_400_000);

/** pm_shots_list: newest first. `ready` is false until the server is set up to take them (BYAI_SHOTS=on). */
export interface PmShotsView { ready: boolean; canTake: boolean; sets: PmShotSet[] }

/** Site analytics (Tools › Ship): cookie-free counts from the site's snippet. No addresses or cookies are kept. */
export const PM_ANALYTICS_RANGES = [7, 30, 90] as const;
export type PmAnalyticsRange = typeof PM_ANALYTICS_RANGES[number];
export interface PmAnalyticsDay { day: string; views: number; visitors: number }
export interface PmAnalyticsView {
  /** The snippet's link token (hosts only; null when off or for others). */
  token: string | null;
  on: boolean;
  canEdit: boolean;
  range: PmAnalyticsRange;
  totals: { views: number; visitors: number; prevViews: number; prevVisitors: number };
  /** One row per day of the range, oldest first, zero days included. */
  series: PmAnalyticsDay[];
  pages: { path: string; views: number }[];
  sources: { source: string; views: number }[];
  devices: { device: 'phone' | 'tablet' | 'desktop'; views: number }[];
}
/** Percent change, rounded; null when there is nothing to compare with. */
export const pmChange = (now: number, before: number): number | null => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

/** pm_vault_list: `ready` is false until the server has a vault key (then only env vars can be added). */
export interface PmVaultList { ready: boolean; canEdit: boolean; entries: PmVaultEntry[] }

/**
 * Names a vault entry may not take: ones the docker CLI, the shell, a language runtime or the loader read for themselves
 * (a value there could point Docker at another daemon, or load code into every process of a run). Conservative on
 * purpose: a real app key never needs one of these names.
 */
const VAULT_RESERVED = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'HOSTNAME', 'TERM', 'TMPDIR', 'TMP', 'TEMP', 'ENV', 'BASH_ENV',
  'IFS', 'PS4', 'CDPATH', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP',
  'PERL5LIB', 'PERL5OPT', 'RUBYOPT', 'RUBYLIB', 'JAVA_TOOL_OPTIONS', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'SSL_CERT_FILE',
  'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'FTP_PROXY']);
const VAULT_RESERVED_PREFIX = /^(?:DOCKER_|LD_|DYLD_|NPM_CONFIG_|BUILDKIT_|COMPOSE_|XDG_|GCONV_|MALLOC_|BYAI_|POTLUCK_)/;
/** True when `name` is one the vault refuses (see VAULT_RESERVED). */
export const pmVaultNameReserved = (name: string): boolean => VAULT_RESERVED.has(name) || VAULT_RESERVED_PREFIX.test(name);

/** A launch check item id, for "Make tasks". */
export type PmLaunchItemId = string;
export type { PmLaunchCheck };

/** "a1b2c3d" from a full sha. */
export const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : '');
