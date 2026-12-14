/**
 * Shared folders for folder rooms (rooms with no GitHub repo). The safety rules both ends enforce:
 * - Files leave the host's computer only after the host saw the exact list and tapped Share (the airlock).
 * - Everyone else's AIs work on their own copy and send proposals (a diff against a version).
 * - Only the host taps Apply, bound to that proposal's digest; the host's own computer writes it, with a backup first.
 * Paths are relative, forward-slash, and never reach outside the folder; keys, secrets and tool folders never travel.
 */

/** One file in a version: its content's sha256 (hex) and size in bytes. */
export interface FolderFile { sha: string; size: number }
/** A version of the room copy: every file in it, by relative path. */
export type FolderFiles = Record<string, FolderFile>;
/** One change in a proposal: the new content's sha256, or null to delete the file. */
export interface FolderChange { path: string; sha: string | null; size: number }
export type ProposalStatus = 'open' | 'approved' | 'applied' | 'declined' | 'conflict';
export interface FolderProposalSummary {
  id: number; base: number; by: string; owner: string; summary: string; status: ProposalStatus; at: number;
  digest: string; changes: number; risky: number; decidedAt?: number; appliedVersion?: number; conflicts?: string[];
}
export interface FolderProposal extends FolderProposalSummary { list: FolderChange[] }
/** What the host's computer found when asked to share: names and sizes only, never contents. */
export interface FolderPreview { id: string; at: number; files: { path: string; size: number }[]; left: { path: string; reason: string }[]; bytes: number }
export interface FolderStatus {
  head: { n: number; at: number; files: number; bytes: number } | null;
  /** The host asked to share and their computer has not answered yet (ms timestamp), or null. */
  shareRequested: number | null;
  preview: FolderPreview | null;
  proposals: FolderProposalSummary[];
  limits: typeof FOLDER_LIMITS;
  /** GET /api/folder only: the caller is the host, or one of the host's own AIs. */
  host?: boolean;
}

export const FOLDER_LIMITS = { fileBytes: 5 * 1024 ** 2, totalBytes: 50 * 1024 ** 2, files: 2000, proposalChanges: 200, proposalBytes: 20 * 1024 ** 2, openProposals: 20, summaryChars: 200 } as const;

const SHA = /^[a-f0-9]{64}$/;
export const isSha = (v: unknown): v is string => typeof v === 'string' && SHA.test(v);

/** Folders whose contents never travel: version control, dependencies, caches and every place keys and logins live. */
const DENY_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', '.ssh', '.gnupg', '.aws', '.azure', '.gcloud', '.kube', '.docker', '.bringyourai', '.byai',
  '.venv', 'venv', '__pycache__', '.cache', '.next', '.terraform', '.vercel', '.netlify', '.idea', '.vscode']);
/** Files that hold keys, passwords or logins, plus operating system clutter. */
const DENY_FILES: [RegExp, string][] = [
  [/^\.env(\..+)?$/i, 'environment file (often holds passwords and keys)'],
  [/\.(pem|key|p12|pfx|keystore|jks|ppk|asc|gpg|kdbx|kdb|ovpn)$/i, 'key or password file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH key'],
  [/^(\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.htpasswd|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|service-account.*\.json)$/i, 'login or credentials file'],
  [/^(\.ds_store|thumbs\.db|desktop\.ini)$/i, 'system clutter'],
];
/** Example env files are meant to be shared. */
const ENV_EXAMPLE = /^\.env\.(example|sample|template|dist)$/i;

/**
 * Files a reviewer should look at twice: they can run code on the next build or start (scripts, installers, hooks,
 * workflows, package manifests with install scripts). Applying never runs anything; this only marks them.
 */
export function isRiskyPath(path: string): boolean {
  const base = path.split('/').pop()!.toLowerCase();
  return /\.(bat|cmd|ps1|psm1|sh|bash|zsh|command|exe|dll|msi|scr|vbs|vbe|jar|com|app|appimage|reg|lnk|desktop|service|plist)$/.test(base)
    || ['package.json', 'makefile', 'dockerfile', 'setup.py', 'pyproject.toml', 'build.gradle', 'pom.xml', 'cargo.toml', '.bashrc', '.zshrc', '.profile'].includes(base)
    || path.startsWith('.github/workflows/') || path.startsWith('.husky/');
}

/** Why a path may not be in a shared folder at all, or null when it may. Checked on both ends. */
export function folderPathProblem(path: string): string | null {
  if (typeof path !== 'string' || !path || path.length > 400) return 'name too long';
  if (path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path) || /[\u0000-\u001f\u007f]/.test(path)) return 'not a plain path inside the folder';
  const parts = path.split('/');
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.length > 255 || /[<>:"|?*]/.test(p) || /[. ]$/.test(p)) return 'not a plain path inside the folder';
    if (DENY_DIRS.has(p.toLowerCase())) return 'inside a folder that never travels (keys, tools or dependencies)';
    // Names Windows reserves for devices: writing one there would not make a file.
    if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(p)) return 'a name Windows reserves';
    // Windows short (8.3) names: "GIT~1" can be another way to write ".git", so a name with ~ and a digit never travels.
    if (/~\d/.test(p)) return 'a Windows short name (could point at a hidden folder)';
  }
  const base = parts.at(-1)!;
  if (ENV_EXAMPLE.test(base)) return null;
  for (const [re, why] of DENY_FILES) if (re.test(base)) return why;
  return null;
}

/**
 * Text that looks like a key, token or private key: what it is in words, and the Vault name it would go under. Scanned in
 * every text file before it leaves a computer (secretIn), and in every project chat message (chat-signals.ts). The most
 * specific patterns come first, so an Anthropic key is named as one, not as any AI service key.
 */
export const SECRET_PATTERNS: readonly (readonly [RegExp, string, string])[] = [
  [/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/, 'a private key', 'PRIVATE_KEY'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key', 'AWS_ACCESS_KEY_ID'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/, 'a GitHub token', 'GITHUB_TOKEN'],
  [/\bsk-ant-[A-Za-z0-9_-]{24,}/, 'an Anthropic key', 'ANTHROPIC_API_KEY'],
  [/\bsk-or-v1-[A-Za-z0-9]{24,}/, 'an OpenRouter key', 'OPENROUTER_API_KEY'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}/, 'an AI service key', 'OPENAI_API_KEY'],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{20,}/, 'a Stripe key', 'STRIPE_SECRET_KEY'],
  [/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}/, 'a Slack token', 'SLACK_TOKEN'],
  [/\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{10,}/, 'a Slack webhook', 'SLACK_WEBHOOK_URL'],
  [/\bhttps:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/, 'a Discord webhook', 'DISCORD_WEBHOOK_URL'],
  [/\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b/, 'a Discord bot token', 'DISCORD_BOT_TOKEN'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google key', 'GOOGLE_API_KEY'],
  [/\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}/, 'a Resend key', 'RESEND_API_KEY'],
  [/\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, 'a SendGrid key', 'SENDGRID_API_KEY'],
  [/\b(?:AC|SK)[0-9a-f]{32}\b/, 'a Twilio key', 'TWILIO_KEY'],
  [/\bhf_[A-Za-z0-9]{30,}/, 'a Hugging Face token', 'HF_TOKEN'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token', 'GITLAB_TOKEN'],
  [/\bdop_v1_[a-f0-9]{64}/, 'a DigitalOcean token', 'DIGITALOCEAN_TOKEN'],
  [/\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}/, 'a Shopify token', 'SHOPIFY_TOKEN'],
  [/\bkey-[0-9a-f]{32}\b/, 'a Mailgun key', 'MAILGUN_API_KEY'],
  [/\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s:@/]*:[^\s@]+@/, 'a database password', 'DATABASE_URL'],
  // Any other link with a password in it (ftp://user:pw@, https://user:pw@, smtp://…).
  [/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s:@/]*:[^\s@/]+@/, 'a password in a link', 'SERVICE_URL'],
  [/\bbyai_[A-Za-z0-9_-]{30,}/, 'a Bring Your AI key', 'BYAI_KEY'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token', 'NPM_TOKEN'],
];
/** What secret a text seems to hold, or null. Binary content (a NUL byte in the first 8 KB) is not scanned. */
export const looksBinary = (content: Uint8Array) => content.subarray(0, 8192).includes(0);
export function secretIn(content: Uint8Array): string | null {
  if (looksBinary(content)) return null;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(content);
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
  return null;
}

/** Canonical form of a proposal for its digest: base version and changes sorted by path. */
export function proposalCanonical(base: number, changes: readonly FolderChange[]): string {
  return JSON.stringify({ base, changes: [...changes].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(c => [c.path, c.sha, c.size]) });
}
