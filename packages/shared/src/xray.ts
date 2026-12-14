export { parseGitHubRepoLink } from './rooms.js';

/**
 * Repo X-ray: a one-screen map of a GitHub repo, built from GitHub's API in a few calls with no AI involved, so it
 * is instant and costs nobody's subscription. It shows what the code is made of, where it changes most, which files
 * are risky to touch, and a few good first tasks. The room's own repo can be private (the room's GitHub App reads
 * it); any other link has to be a public repo.
 */
export interface RepoXray {
  repo: string;
  url: string;
  description: string;
  defaultBranch: string;
  private: boolean;
  stars: number;
  /** ISO time of the last push, or '' when GitHub did not say. */
  pushedAt: string;
  license: string;
  /** Files in the tree; `truncated` when GitHub cut a very large tree short (counts are then a floor). */
  stats: { files: number; sourceFiles: number; testFiles: number; sizeKb: number; truncated: boolean };
  /** Languages by share of source bytes, biggest first (at most 6, shares add to ~1). */
  languages: { name: string; share: number }[];
  /** Frameworks and tools spotted from manifest files ("React", "Vite", "Docker", "GitHub Actions" …). */
  stack: string[];
  /** The main parts of the code: top folders (and packages in a monorepo), with what each one seems to be. */
  areas: XrayArea[];
  /** Where to start reading. */
  entryPoints: string[];
  /** Files changed most in the recent commits GitHub showed us (`sampleCommits` of them). */
  hotspots: { path: string; changes: number; authors: number }[];
  sampleCommits: number;
  /** Files to touch carefully, each with a plain reason. */
  risky: { path: string; why: string }[];
  /** Small, well-defined things a newcomer (or a new AI) could pick up. Open issues first, then gaps we spotted. */
  firstTasks: { title: string; why: string; url?: string }[];
  health: { readme: boolean; license: boolean; tests: boolean; ci: boolean; contributing: boolean };
  activity: { commits: number; authors: number; lastCommitAt: string };
  generatedAt: number;
}

export interface XrayArea { path: string; role: string; files: number }

/** Ask the codebase: the longest question. */
export const ASK_CODE_MAX = 1000;
/** The stamp an Ask the codebase question carries in the chat. */
export const ASK_CODE_VIA = 'Ask the codebase';

/** The words a room shows for a file count ("1 file", "2,310 files"). */
export const fileCount = (n: number): string => `${n.toLocaleString('en-US')} file${n === 1 ? '' : 's'}`;
