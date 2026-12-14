/**
 * Developer tools: client site backups, the runtime helpers only the tool's pages and the host use. Not re-exported by the
 * package index (so the room's startup bundle does not carry them); import from '@bringyourai/shared/devtools-kit'.
 */
import { z } from 'zod';
import { DT_BACKUP_MAX_PARTS, DT_BACKUP_PART_BYTES, DT_BACKUP_URL_BATCH } from './backups.js';
import type { DtBackupProvider, DtDrill } from './backups.js';

// ---------- Pure helpers ----------

const REGION = /^[a-z0-9-]{2,32}$/;
const BUCKET = /^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/;
const HOST = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Checks a bucket name; returns a plain problem or null. */
export function dtBucketProblem(bucket: string): string | null {
  if (!BUCKET.test(bucket) || bucket.includes('..')) return 'Use the bucket name exactly as your storage shows it (3 to 63 letters, numbers, dots or dashes).';
  return null;
}
/** A key prefix inside the bucket: '' or 'path/like/this/'. Returns null when it is not usable. */
export function dtBucketPrefix(raw: string): string | null {
  const p = raw.trim().replace(/^\/+/, '');
  if (!p) return '';
  if (p.length > 200 || !/^[A-Za-z0-9!_.*'()/-]+$/.test(p) || p.split('/').some(s => s === '.' || s === '..') || p.includes('//')) return null;
  return p.endsWith('/') ? p : `${p}/`;
}

/**
 * The https endpoint for a provider and region, or a plain problem. R2 needs the account's endpoint (or its 32-character
 * account id); "other" needs the full https address. No paths, user names or ports other than 443.
 */
export function dtBucketEndpoint(provider: DtBackupProvider, region: string, endpoint?: string | null): { endpoint: string } | { problem: string } {
  if (!REGION.test(region)) return { problem: 'Use the region code your storage shows, for example us-east-1.' };
  if (provider === 's3') return { endpoint: `https://s3.${region}.amazonaws.com` };
  if (provider === 'b2') return { endpoint: `https://s3.${region}.backblazeb2.com` };
  if (provider === 'wasabi') return { endpoint: `https://s3.${region}.wasabisys.com` };
  const raw = (endpoint ?? '').trim();
  if (provider === 'r2' && /^[0-9a-f]{32}$/i.test(raw)) return { endpoint: `https://${raw.toLowerCase()}.r2.cloudflarestorage.com` };
  let url: URL;
  try { url = new URL(raw); } catch { return { problem: provider === 'r2' ? 'Paste your R2 endpoint (https://<account id>.r2.cloudflarestorage.com) or the account id.' : 'Paste the storage endpoint, starting with https://' }; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || !HOST.test(host)) {
    return { problem: 'Use the endpoint address only: https:// and the host name, with no path, port or user name.' };
  }
  if (provider === 'r2' && !/\.r2\.cloudflarestorage\.com$/.test(host)) return { problem: 'An R2 endpoint ends in .r2.cloudflarestorage.com.' };
  return { endpoint: `https://${host}` };
}
/** One site's folder in the bucket: "<prefix><name-slug>-<id>/". Its lifecycle rule and test listing use this prefix. */
export function dtBackupFolder(prefix: string, siteId: number, siteName: string): string {
  const slug = siteName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'site';
  return `${prefix}${slug}-${siteId}/`;
}
/** Path-style URLs for R2 and other storage, and for any bucket name a virtual host cannot carry (dots, capitals). */
export const dtBucketPathStyle = (provider: DtBackupProvider, bucket: string): boolean => provider === 'r2' || provider === 'other' || /[.A-Z_]/.test(bucket);

/** The bucket lifecycle rule to set: expire this site's backups after keepDays and clear unfinished uploads. */
export function dtLifecycleRule(provider: DtBackupProvider, prefix: string, keepDays: number): { how: string; json: string } {
  if (provider === 'b2') {
    return {
      how: 'In Backblaze, open the bucket\'s Lifecycle Settings, choose custom rules and add this one. B2 hides files after the first number of days and deletes hidden files after the second.',
      json: JSON.stringify([{ fileNamePrefix: prefix, daysFromUploadingToHiding: keepDays, daysFromHidingToDeleting: 1 }], null, 2),
    };
  }
  const rule = { Rules: [{ ID: 'bring-your-ai-backups', Filter: { Prefix: prefix }, Status: 'Enabled', Expiration: { Days: keepDays }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 2 } }] };
  const where = provider === 'r2' ? 'In Cloudflare, open the bucket\'s Settings, then Object lifecycle rules, and match this rule, or apply the JSON with the S3 API.'
    : provider === 'wasabi' ? 'In the Wasabi console, open the bucket\'s lifecycle settings and match this rule, or apply the JSON with the S3 API.'
      : 'Apply it with: aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration file://lifecycle.json';
  return { how: `${where} If the bucket already has rules, add this one to them.`, json: JSON.stringify(rule, null, 2) };
}

/** "Restore test passed on Dec 6, 2026: database imported, homepage returned 200, wp-login reachable." Never more than it showed. */
export function dtDrillSummary(d: Pick<DtDrill, 'status' | 'checks' | 'doneAt'>, date: (ms: number) => string): string {
  if (d.status === 'passed' && d.doneAt !== null) {
    const said = (id: string) => d.checks.some(c => c.id === id && c.ok);
    const parts = [said('import') && 'database imported', said('rows') && 'row counts matched', said('homepage') && 'homepage returned 200', said('login') && 'wp-login reachable'].filter(Boolean);
    return `Restore test passed on ${date(d.doneAt)}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
  }
  if (d.status === 'failed') {
    const bad = d.checks.find(c => !c.ok);
    return `Restore test failed${d.doneAt ? ` on ${date(d.doneAt)}` : ''}${bad ? `: ${bad.label.toLowerCase()}${bad.detail ? ` (${bad.detail})` : ''}` : ''}.`;
  }
  if (d.status === 'expired') return 'Restore test expired before a runner reported back.';
  return d.status === 'running' ? 'Restore test running.' : 'Restore test waiting for a runner.';
}

/** When a site's next restore test is due: drillEveryDays after the last pass, or after the first finished backup. */
export function dtDrillDue(everyDays: number, lastPassedAt: number | null, firstOkAt: number | null, now: number): { dueAt: number | null; overdue: boolean } {
  if (everyDays <= 0 || firstOkAt === null) return { dueAt: null, overdue: false };
  const dueAt = (lastPassedAt ?? firstOkAt) + everyDays * 86_400_000;
  return { dueAt, overdue: now > dueAt };
}

// ---------- The plugin's payloads (public routes under /hooks/pm/backup/) ----------

const ver = z.string().trim().max(64).regex(/^[A-Za-z0-9.+~_ -]*$/);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const DtBackupHelloSchema = z.object({ plugin: ver, php: ver, wp: ver, site: z.string().max(500).optional() });
export const DtBackupStartSchema = DtBackupHelloSchema;
export const DtBackupPartsSchema = z.object({ jobId: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/), from: z.number().int().min(1).max(DT_BACKUP_MAX_PARTS), count: z.number().int().min(1).max(DT_BACKUP_URL_BATCH * 2) });
export const DtBackupManifestSchema = z.object({
  format: z.literal(1),
  plugin: ver, php: ver, wp: ver, site: z.string().max(500),
  tablePrefix: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
  files: count, fileBytes: count, dbBytes: count,
  tables: z.array(z.object({ name: z.string().regex(/^[A-Za-z0-9_$-]{1,64}$/), rows: count })).max(5_000),
  skipped: z.array(z.string().max(300)).max(50), skippedCount: count,
  bytes: count, sha256: hex64,
});
export type DtBackupManifest = z.infer<typeof DtBackupManifestSchema>;
export const DtBackupCompleteSchema = z.object({
  jobId: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/),
  parts: z.array(z.object({ n: z.number().int().min(1).max(DT_BACKUP_MAX_PARTS), etag: z.string().regex(/^"?[A-Za-z0-9+/=_-]{1,128}"?$/), bytes: z.number().int().min(1).max(DT_BACKUP_PART_BYTES), sha256: hex64 }))
    .min(1).max(DT_BACKUP_MAX_PARTS),
  manifest: DtBackupManifestSchema,
});
export const DtBackupFailSchema = z.object({ jobId: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/), reason: z.string().max(500) });
/** What drill.sh posts back. The server records it as the runner's report; it cannot see the runner's machine. */
export const DtDrillResultSchema = z.object({
  status: z.enum(['passed', 'failed']),
  checks: z.array(z.object({ id: z.string().regex(/^[a-z_]{1,24}$/), label: z.string().max(120), ok: z.boolean(), detail: z.string().max(300).optional() })).max(20),
  ms: z.number().int().min(0).max(7 * 86_400_000).optional(),
  runner: z.string().max(120).optional(),
  log: z.string().max(20_000).optional(),
});
