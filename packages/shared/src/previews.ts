/**
 * Live previews and one-click deploy.
 *
 * A preview is the running copy of a PR that the repo's own hosting builds (Vercel, Netlify, Cloudflare Pages, GitHub
 * Pages, Render and the like). The room never runs anyone's code on the open internet itself: it reads the GitHub
 * Deployments (and preview commit statuses) on the PR's head commit and shows the link. "Live" is the same thing for
 * the merge commit, or the site link the host saved.
 *
 * Deploy is the host pressing one button on a merged task: the room starts the repo's own deploy workflow
 * (GitHub Actions, workflow_dispatch) on the default branch and reports back. Only the host can press it.
 */

export type PreviewState = 'building' | 'ready' | 'failed';

export interface DeployRun {
  state: 'running' | 'done' | 'failed';
  /** Absent only in deploy records from older hosts. */
  runId?: number;
  /** Fallback link for a confirmed production deployment with no URL. */
  siteUrl?: string;
  /** The GitHub Actions run, once GitHub reports it. */
  runUrl: string | null;
  /** Member id of the host who pressed Deploy. */
  by: string;
  at: number;
}

export interface PreviewInfo {
  taskId: number;
  /** The commit the link is for: the PR head for a preview, the merge commit for live. */
  sha: string;
  kind: 'preview' | 'live';
  state: PreviewState;
  /** https only; null while building or when the host did not save a site link. */
  url: string | null;
  /** Who hosts it, for the chip: "Vercel", "Netlify", or the link's host name. */
  provider: string;
  checkedAt: number;
  deploy?: DeployRun;
}

/** One deployment the GitHub adapter found on a commit. */
export interface FoundDeployment { url: string | null; provider: string; state: PreviewState; production: boolean }

export interface DeployWorkflow { path: string; name: string }

/** What the host sees in Previews and deploy. `workflows` is null when the room cannot list them (App permission). */
export interface DeploySettings {
  workflow: string | null; liveUrl: string | null; workflows: DeployWorkflow[] | null; previews: boolean;
  /** The repo's default branch, for Deploy setup's "add the file on GitHub" link. Absent when GitHub did not say. */
  defaultBranch?: string;
}

export const MAX_PREVIEW_URL = 300;
/** `.github/workflows/<file>.yml`, the only shape the room will start. */
export const WORKFLOW_PATH = /^\.github\/workflows\/[A-Za-z0-9_.-]{1,80}\.ya?ml$/;

/** An https link with no user name or password, or null. Previews are opened on phones: nothing else gets a button. */
export function safePreviewUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_PREVIEW_URL || /\s/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch { return null; }
}

const PROVIDERS: [RegExp, string][] = [
  [/(^|\.)vercel\.app$/, 'Vercel'], [/(^|\.)netlify\.app$/, 'Netlify'], [/(^|\.)pages\.dev$/, 'Cloudflare'],
  [/(^|\.)github\.io$/, 'GitHub Pages'], [/(^|\.)onrender\.com$/, 'Render'], [/(^|\.)up\.railway\.app$/, 'Railway'],
  [/(^|\.)fly\.dev$/, 'Fly'], [/(^|\.)surge\.sh$/, 'Surge'], [/(^|\.)web\.app$/, 'Firebase'], [/(^|\.)firebaseapp\.com$/, 'Firebase'],
  [/(^|\.)amplifyapp\.com$/, 'Amplify'], [/(^|\.)deno\.dev$/, 'Deno'],
];
/** Hosts whose commit-status links are themselves the preview (Vercel's status links to its dashboard, so it is not here). */
export function previewHost(hostname: string): string | null {
  const h = hostname.toLowerCase();
  for (const [re, name] of PROVIDERS) if (re.test(h)) return name;
  return null;
}
/** "Vercel" for a vercel.app link, otherwise the host name without www. */
export function providerOf(url: string): string {
  try { const h = new URL(url).hostname; return previewHost(h) ?? h.replace(/^www\./, ''); } catch { return 'Preview'; }
}

export function previewFor(previews: readonly PreviewInfo[], taskId: number, kind?: PreviewInfo['kind']): PreviewInfo | undefined {
  return previews.find(p => p.taskId === taskId && (!kind || p.kind === kind));
}

/** One-tap setup links for the common hosts, for a repo that has no previews yet. */
export function previewSetupLinks(repo: string): { name: string; url: string }[] {
  const gh = `https://github.com/${repo}`;
  return [
    { name: 'Vercel', url: `https://vercel.com/new/import?s=${encodeURIComponent(gh)}` },
    { name: 'Netlify', url: 'https://app.netlify.com/start' },
    { name: 'Cloudflare Pages', url: 'https://dash.cloudflare.com/?to=/:account/pages/new/provider/github' },
  ];
}

/**
 * What the room learned about a preview or live link so the app can show it, not just link it: whether the site lets
 * itself be shown inside a frame (no X-Frame-Options, no frame-ancestors that shuts us out), its page title, and its
 * share picture (og:image) as a data: URL the room fetched, so the browser never loads anything from a site it was
 * not asked to open. Only links already on the room's own preview list are looked at.
 */
export interface SitePeek { url: string; frame: boolean; title: string | null; image: string | null; checkedAt: number }

/** True when a page's response headers let another site show it in a frame. */
export function frameAllowed(headers: Record<string, string | string[] | undefined>): boolean {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(', ') : v ?? '').trim();
  if (one(headers['x-frame-options'])) return false;
  for (const policy of one(headers['content-security-policy']).split(/[;,]/)) {
    const m = /^\s*frame-ancestors\s+(.*)$/i.exec(policy);
    if (!m) continue;
    const sources = m[1]!.trim().split(/\s+/);
    if (!sources.some(s => s === '*' || s === 'https:')) return false;
  }
  return true;
}
