/**
 * Developer tools: client site backups and restore tests (Agency). Types, limits and the commands (spread into
 * PM_COMMANDS by devtools/index.ts); the helpers and the plugin's payload schemas are in backups-kit.ts.
 *
 * The backup bytes go from the client's WordPress site straight to the agency's own S3-compatible bucket (Amazon S3,
 * Backblaze B2, Cloudflare R2, Wasabi or another). Our server keeps the bucket keys sealed, presigns the upload URLs
 * per job and keeps metadata only. Restore tests run on the agency's own machine or private CI, never on our server.
 */
import { z } from 'zod';
import { id, name, reqId } from './common.js';

export const DT_MAX_BACKUP_SITES = 25;
/** The plugin uploads in 8 MiB parts (S3 needs at least 5 MiB for every part but the last). */
export const DT_BACKUP_PART_BYTES = 8 * 1024 * 1024;
/** S3's multipart ceiling: 10,000 parts, so one backup is at most about 78 GiB. */
export const DT_BACKUP_MAX_PARTS = 10_000;
/** Upload URLs handed out per call, and how long each one works. */
export const DT_BACKUP_URL_BATCH = 16;
export const DT_BACKUP_URL_TTL_S = 3_600;
/** A restore test's download link and one-time token last this long. */
export const DT_BACKUP_DRILL_TTL_MS = 24 * 60 * 60_000;
/** Backup metadata is kept this many days past the site's keepDays (the bucket's lifecycle rule removes the files). */
export const DT_BACKUP_META_GRACE_DAYS = 30;

export const DT_BACKUP_PROVIDERS = ['s3', 'b2', 'r2', 'wasabi', 'other'] as const;
export type DtBackupProvider = typeof DT_BACKUP_PROVIDERS[number];
export const DT_BACKUP_PROVIDER_NAME: Record<DtBackupProvider, string> = {
  s3: 'Amazon S3', b2: 'Backblaze B2', r2: 'Cloudflare R2', wasabi: 'Wasabi', other: 'Other S3-compatible storage',
};
/** A sensible region to start from per provider (the person can change it). */
export const DT_BACKUP_DEFAULT_REGION: Record<DtBackupProvider, string> = { s3: 'us-east-1', b2: 'us-west-004', r2: 'auto', wasabi: 'us-east-1', other: 'us-east-1' };

/** Where backups go. Never the keys themselves: only the last characters of the access key id. */
export interface DtBackupBucket {
  provider: DtBackupProvider; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean;
  keyHint: string | null; keysSaved: boolean; testedAt: number | null; testOk: boolean | null; testNote: string | null;
}
export interface DtBackupSite {
  id: number; name: string; url: string; keepDays: number; drillEveryDays: number; createdAt: number;
  bucket: DtBackupBucket | null;
  plugin: { connected: boolean; keyId: string | null; keyHint: string | null; lastSeen: number | null; version: string | null; php: string | null; wp: string | null };
  lastOkAt: number | null;
  /** Restore tests: the last pass, when the next is due, and whether it is overdue (only once a backup exists). */
  drill: { lastPassedAt: number | null; dueAt: number | null; overdue: boolean };
  /** Why the last nudge to start a backup did not reach the plugin; gone once one goes through. */
  lastKickError?: string;
}
export type DtBackupStatus = 'running' | 'ok' | 'partial' | 'failed';
export interface DtBackupPoint {
  id: number; siteId: number; startedAt: number; at: number | null; status: DtBackupStatus;
  files: number; bytes: number; dbBytes: number; tableCount: number; rowCount: number; parts: number;
  /** SHA-256 over the parts' SHA-256 values (one lowercase hex value per line, in part order). */
  sha256: string | null; objectKey: string; plugin: string | null; php: string | null; wp: string | null; skipped: number; note: string | null;
  /** The server's own presence check: the object exists in the bucket and its size matches. Weaker than a restore test. */
  presence: { at: number; ok: boolean; detail: string } | null;
}
export type DtDrillStatus = 'waiting' | 'running' | 'passed' | 'failed' | 'expired';
export interface DtDrillCheck { id: string; label: string; ok: boolean; detail?: string }
export interface DtDrill {
  id: number; siteId: number; pointId: number; status: DtDrillStatus; checks: DtDrillCheck[]; byId: string;
  queuedAt: number; startedAt: number | null; doneAt: number | null; ms: number | null; runner: string | null; log: string;
}
export interface DtBackupsView {
  sites: DtBackupSite[]; points: DtBackupPoint[]; drills: DtDrill[]; canEdit: boolean; vaultReady: boolean;
  /** The project's id in the plugin and restore test addresses (/hooks/pm/backup/<roomId>/...), when the server knows it. */
  roomId: string | null;
}
/** What pm_backup_drill answers: the test and its one-time token (shown once). */
export interface DtDrillStart { drill: DtDrill; token: string }

/** The default prefix, so backups never mix with the rest of a bucket that holds other things. */
export const DT_BACKUP_DEFAULT_PREFIX = 'bringyourai-backups/';
export type { DtBackupManifest } from './backups-kit.js';

export const DT_BACKUP_COMMANDS = /* @__PURE__ */ (() => [
  // Backups and restore tests (Agency).
  z.object({ type: z.literal('pm_backup_view'), reqId }),
  z.object({ type: z.literal('pm_backup_site_save'), reqId, id: id.optional(), name, url: z.string().trim().min(1).max(500),
    keepDays: z.number().int().min(1).max(365).optional(), drillEveryDays: z.number().int().min(0).max(90).optional() }),
  z.object({ type: z.literal('pm_backup_site_delete'), reqId, id }),
  /** Where this site's backups go. Leave both keys out to keep the saved ones (changing the bucket keeps them too). */
  z.object({ type: z.literal('pm_backup_bucket_save'), reqId, siteId: id, provider: z.enum(DT_BACKUP_PROVIDERS), region: z.string().trim().min(2).max(32),
    bucket: z.string().trim().min(3).max(63), prefix: z.string().trim().max(200).optional(), endpoint: z.string().trim().max(300).optional(),
    accessKeyId: z.string().trim().min(4).max(128).optional(), secretAccessKey: z.string().trim().min(8).max(256).optional() }),
  /** Lists one key under the prefix with the saved keys: proves the endpoint, bucket and keys work together. */
  z.object({ type: z.literal('pm_backup_bucket_test'), reqId, siteId: id }),
  /** The plugin's connect key for one site (shown once; a new one stops the old). */
  z.object({ type: z.literal('pm_backup_key'), reqId, siteId: id }),
  /** Asks the site's plugin to start a backup now (or carry on with the one it is on). */
  z.object({ type: z.literal('pm_backup_run'), reqId, siteId: id }),
  /** The server's presence check for one backup: the object exists and its size matches. */
  z.object({ type: z.literal('pm_backup_presence'), reqId, pointId: id }),
  /** A restore test for a backup (the newest finished one by default), with a one-time token for the runner. */
  z.object({ type: z.literal('pm_backup_drill'), reqId, siteId: id, pointId: id.optional() }),
  z.object({ type: z.literal('pm_backup_export'), reqId }),
] as const)();
