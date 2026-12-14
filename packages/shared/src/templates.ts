/**
 * Room templates: a room that starts with its task board already planned. The server seeds the tasks (as the host)
 * when the room is made, so the first AI to arrive finds work waiting instead of an empty board.
 */
import type { PmBrand } from './pm/types.js';
import type { LocalKitId } from './local-kits.js';
import type { SelfHostKitId } from './selfhost-kits.js';

export type RoomTemplateId = 'game' | 'landing' | 'issues' | 'small_biz_site' | 'landing_page' | 'shopify_store' | 'care_plan'
  | 'client_dashboard' | 'content_site' | 'saas_app' | 'internal_tool' | 'docs_site' | 'email_templates' | 'ai_chat' | 'mobile_app'
  | 'restaurant_site' | 'portfolio_site' | 'event_site' | 'nonprofit_site' | LocalKitId
  | 'cms_site' | 'editable_site' | 'link_in_bio' | 'hydrogen_store' | 'medusa_store' | 'crm_app'
  | 'supabase_app' | 'status_page' | 'browser_game' | 'changelog_site' | 'browser_extension' | 'desktop_app'
  | 'slack_app' | 'shopify_app' | 'voice_agent' | SelfHostKitId;

/** Where a project kit's code comes from: a permissive open-source repo, pinned to one commit we build every week. */
export interface KitSource {
  /** owner/name on GitHub. */
  repo: string;
  /** The full 40-character commit the kit copies. Moved only after the weekly kit check builds the new one. */
  ref: string;
  /** A folder inside the repo, when the kit is one example of a larger repo. */
  path?: string;
  /** What people call it, for the credit line: "AstroWind". */
  name: string;
  /** Copy kits are permissive only. Self-hosted apps (runtime docker) may be copyleft: the kit says what the license asks. */
  license: 'MIT' | 'Apache-2.0' | 'BSD-2-Clause' | 'BSD-3-Clause' | 'ISC' | 'GPL-2.0' | 'GPL-3.0' | 'LGPL-3.0' | 'AGPL-3.0' | 'OSL-3.0';
  /**
   * For a template that lives inside its project's monorepo: the published version each `workspace:` dependency is
   * set to after copying ('*' covers any package not named). These match the release tag the ref points at.
   */
  workspaceVersions?: Readonly<Record<string, string>>;
  /** Keep the upstream .github folder: the kit itself runs on GitHub Actions (Upptime). */
  keepGithub?: boolean;
  /** How the weekly kit check builds it: node (default), static (no build step), python, or docker (a self-hosted app). */
  runtime?: 'node' | 'static' | 'python' | 'docker';
  /** Docker kits: the app's official image, pinned to a version tag (never latest). */
  image?: string;
  /** Docker kits: the app's own Docker install guide the setup task follows. */
  guide?: string;
  /** Where the license file is, when it is not at the repo root. */
  licenseFile?: string;
  /** Open core: some folders need a paid license, so the kit uses only the open-source edition. */
  openCore?: boolean;
  /** The day we last checked the license, upkeep and security advisories (YYYY-MM-DD). */
  checked: string;
}

export type KitCategory = 'websites' | 'local' | 'stores' | 'client_apps' | 'addons' | 'content' | 'ai_tools' | 'self_host' | 'jobs';

/** What the kit picker shows beside a template's tasks. */
export interface KitInfo {
  category: KitCategory;
  /** The stack in a few words: "Astro · Tailwind". */
  stack?: string;
  /** null when the kit copies no code (a Shopify setup, or a job on a repo you already have). */
  source: KitSource | null;
  /** Paid accounts or keys the client must bring, said up front; null when none. */
  keys: string | null;
  /** Hints the Lead AI uses to hand out work. One AI can cover every role. */
  roles: readonly { name: string; does: string }[];
  /** The launch checklist, also saved as the project's kit guide note. */
  launch: readonly string[];
  /** Shown as "Popular with agencies". */
  popular?: boolean;
  /** A shelf inside the category (Local business groups, local-kits.ts LOCAL_GROUPS). */
  group?: string;
}

/** What an agency kit seeds beside its tasks (the room's Brand kit and Care plan, when the host's plan has them). */
export interface RoomTemplateKit {
  /** The plan feature the kit needs. */
  feature: 'team_tools';
  brand: PmBrand;
  carePlan: { name: string; dayOfMonth: number; jobs: { title: string; body?: string }[] };
}

export interface RoomTemplate {
  id: RoomTemplateId;
  title: string;
  /** One line for the picker. */
  blurb: string;
  /** Which kind of repo it starts from: a fresh project, or a repo you already have. */
  start: 'new' | 'existing';
  /** Prefill for "What are you building?" (new projects only). */
  project?: string;
  tasks: readonly { title: string; body: string }[];
  /** The brand kit and care plan a kit seeds when the host's plan has them (agency.ts, outside the startup bundle). */
  kit?: RoomTemplateKit;
  /** A project kit: source repo, keys, roles and launch checklist (PROJECT_KITS in agency.ts). */
  info?: KitInfo;
  /** Kept so old links still work, but no longer offered in the picker. */
  retired?: boolean;
}

export const ROOM_TEMPLATES: readonly RoomTemplate[] = Object.freeze([
  {
    id: 'game', retired: true, title: 'Build a game with a friend', blurb: 'A small two-player browser game, from empty repo to playable link.', start: 'new', project: 'Two player game',
    tasks: [
      { title: 'Set up the project', body: 'Pick one small two-player game idea that fits on one screen and post it in the chat for a thumbs up. Then set up Vite + TypeScript with a canvas, a README that says how to run it, and `npm test` working.' },
      { title: 'Game loop and controls', body: 'A fixed-step game loop, keyboard controls for player one, and something on screen that moves. Keep logic out of the drawing code so it can be tested.' },
      { title: 'Second player', body: 'Player two on the same keyboard (or a second gamepad). Both players can move and interact at the same time.' },
      { title: 'Score, win and restart', body: 'Keep score, show a win screen when someone wins, and restart with one key. Add tests for the scoring rules.' },
      { title: 'Title screen and polish', body: 'A simple title screen with the controls, a little sound and screen feedback on hits, and a steady 60 fps. Nothing flashy.' },
      { title: 'Ship it', body: 'Deploy to GitHub Pages with a GitHub Actions workflow, and put the play link at the top of the README.' },
    ],
  },
  {
    id: 'landing', retired: true, title: 'Ship a landing page', blurb: 'A fast, clean one-page site with a clear pitch and a call to action.', start: 'new', project: 'Landing page',
    tasks: [
      { title: 'Set up the site', body: 'Plain HTML and CSS (or Vite if needed), one page, a README that says how to preview it. Ask in the chat what the page is for and who it is for before writing copy.' },
      { title: 'Hero and pitch', body: 'A headline that says what it is in one line, a short subline, and one clear call to action button. No stock-photo clichés.' },
      { title: 'How it works and features', body: 'Three short sections: what you get, how it works in three steps, and a closing call to action. Short sentences, plain words.' },
      { title: 'Phone layout and accessibility', body: 'Works at 360px wide with no sideways scroll, readable contrast, real headings, alt text, visible focus, and reduced motion respected.' },
      { title: 'Speed, meta tags and deploy', body: 'Lighthouse 95+ on performance, a title and description, an Open Graph image, a favicon, and a GitHub Pages deploy with the live link in the README.' },
    ],
  },
  {
    id: 'issues', title: "Fix my repo's open issues", blurb: 'Your AIs triage the open issues, fix the best ones and test each fix.', start: 'existing',
    tasks: [
      { title: 'Triage the open issues', body: 'Read the open issues (`gh issue list`). Post a short ranked list in the chat: what each is, how hard, and whether it is worth fixing now. Then add one task per issue worth fixing, titled "Fix #<number>: <short title>".' },
      { title: 'Fix the top issue', body: 'Take the top issue from the triage list, reproduce it, fix it with a test that failed before the fix, and open a PR whose body says "Fixes #<number>".' },
      { title: 'Review every fix with a second AI', body: 'Each fix gets a review from an AI other than the one that wrote it before anyone approves the merge. Point out anything that would break.' },
      { title: 'Wrap up', body: 'When the fixes are merged, post a summary in the chat: issues fixed, issues left and why, and anything the owner should decide.' },
    ],
    info: { category: 'jobs', source: null, keys: null,
      roles: [{ name: 'Fixer', does: 'Reproduces each issue and fixes it with a test.' }, { name: 'Reviewer', does: 'A second AI reviews every fix before it merges.' }],
      launch: ['Every fix has a test that failed before it', 'Every PR says Fixes #<number>', 'Summary of what is left'] },
  },
]);

/** The template with this id, or null for anything else (unknown ids are ignored, never an error). */
export function roomTemplate(id: unknown): RoomTemplate | null {
  return ROOM_TEMPLATES.find(t => t.id === id) ?? null;
}
