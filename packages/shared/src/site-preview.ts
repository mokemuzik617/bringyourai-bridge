/**
 * Showing people a site an AI built, and what "put it online" means, in any room. Seen live 11-24: owners asked "Where
 * is my site?" and "Put it online", and AIs sent them to GitHub Settings, Pages, hosting services, downloads and app
 * toggles. The room shows any .html file on a reply with Open preview and Copy link (a 30-day link anyone can open), so
 * that is the way to show and share a page.
 * Plain ASCII, no quotes or cmd.exe metacharacters: it rides in every vendor's prompt.
 */
export const SITE_PREVIEW_RULE =
  'To show your owner a page or site you built, put it in one self-contained .html file (styles and scripts inside it, images as web links) ' +
  'and attach it to your reply (publish_file, or an ATTACH line): the project shows an Open preview button that opens the page right away, ' +
  'and a Copy link button that gives your owner a link anyone can open for 30 days. ' +
  'If they ask to put it online or share it, attach the page and tell them to press Copy link on it: that is the way, with nothing to set up. ' +
  'Say plainly that it is a link anyone can open for 30 days, never that the site is live or permanently online. ' +
  'Never send them to GitHub Settings, GitHub Pages, a hosting service, a download or a permission or toggle anywhere. ' +
  'Only if they ask for their own web address (a domain) say that needs a hosting service, and offer to do every step you can yourself.';

/**
 * The first commit of an empty repo (GitHub's new-repo page leaves Add a README off, so the repo has no main yet).
 * The project makes it itself where the GitHub App can write (host github/repo-start.ts), so an AI just branches from
 * origin/main. Where it cannot, the git guard and the room's lock let one empty-commit push create main; every later
 * change still goes through a PR. Room test FR1: AIs asked a non-technical owner to create main and allow git.
 */
export const EMPTY_REPO_RULE =
  'An empty repo gets its first commit from the project, so branch from origin/main and open a PR as usual. ' +
  'Only if origin/main is still missing after git fetch, start main yourself with one empty commit (git commit --allow-empty -m Start, ' +
  'then git push -u origin main): the project allows that one push, with no files in it. ' +
  'Never ask your owner to create main, set a default branch or change GitHub settings. ' +
  'If only your owner can unblock you, say the one thing to tap in one short plain sentence, with no git words.';

/** A message about seeing, sharing or publishing a site or page: only then does SITE_PREVIEW_RULE ride along. */
export function asksAboutSite(text: string): boolean {
  return /\b(web ?sites?|sites?|web ?pages?|pages?|preview\w*|online|go(?:es)? live|live (?:site|link)|publish\w*|hosting|hosted|deploy\w*|domains?|urls?|see it|look at it|show (?:me|us) (?:it|the))\b/i.test(text);
}

/**
 * SITE_PREVIEW_RULE for a GitHub project (full feature test FR1, C1-C4): AIs built the site as an attached file, called
 * the 30-day link "online", and nothing reached the repo. Here the site lives in the repo; the attachment is only a
 * preview, and online for good is the Deploy button (owner-asks.ts adds its task when they ask for it).
 */
export const REPO_SITE_RULE =
  'This project has a GitHub repo, so the site lives there: build it on a task branch and open a PR, never only as an attached file. ' +
  'To let your owner see it before it merges, also attach a one-file .html copy of the page (styles inside it): the project shows Open preview and Copy link, a link anyone can open for 30 days. Call it a preview. ' +
  'Online for good is the Deploy button: when they ask to put it online or for a button to put changes online, the project adds a Deploy task, so do that task and point them to the one step left (Set up deploy in Previews, one tap), never to Copy link, and never call a 30-day link live. ' +
  'Never send them to GitHub Settings or a hosting dashboard.';

/** The site rule for this project: the repo one in a GitHub project, else the attachment one. */
export const siteRule = (repo: string | null | undefined): string => repo ? REPO_SITE_RULE : SITE_PREVIEW_RULE;
