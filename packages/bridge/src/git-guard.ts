import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The git guard: what stops a Build AI from overwriting other people's work on GitHub.
 *
 * Claude Code's --disallowedTools rules match the start of a command, so `git push --force` was blocked but
 * `git push origin HEAD --force`, `git push origin +task/1`, `git push origin main` and an early `gh pr merge` were not.
 * The listener now also starts Claude Code with a PreToolUse hook that reads every Bash command the AI is about to run,
 * splits it the way a shell would (quotes, `&&`, `;`, pipes, `$(...)`, `bash -c`, `env`, git aliases) and refuses:
 *  - any push that rewrites or deletes history: --force in any spelling or position, `+refspec`, `:branch`, --delete,
 *    --mirror, --all, --prune, wildcard refspecs, and pushes whose target is hidden behind a variable;
 *  - any push to the default branch (main, master, or whatever origin/HEAD names), spelled out or implied by HEAD,
 *    except the first push to an empty repo (no branches on GitHub yet) when it is one empty commit, which creates main;
 *  - `gh pr merge` unless the room's merge_status said ready for that exact PR and commit (the bridge records each ready
 *    answer in a small file keyed by the AI's token), named with --match-head-commit, and never --admin or --auto;
 *  - wiping local work (reset --hard, clean, filter-branch) and removing other AIs' git worktrees;
 *  - the gh commands that change the account or the repo (api, auth, secret, workflow, repo edit, ...).
 *
 * It is a guard on the AI's own tool calls, not a sandbox: a project's own `npm run` script could still run git. The
 * wall that holds no matter what is GitHub branch protection on main with `bringyourai/gate` required, which the room
 * offers to turn on in one click.
 *
 * `checkCommand` is pure and self-contained (every helper is nested inside it, no imports), because the hook script is
 * built from its source text: one tested implementation, and a hook that starts in milliseconds with plain Node.
 */
export interface GuardEnv {
  /** Runs `git <args>` in `cwd` (or the hook's folder) and returns trimmed stdout, or null when it fails. */
  git(args: string[], cwd?: string): string | null;
  /** Ready gates the room reported to this AI: the only PR and commit pairs `gh pr merge` may name. */
  readyMerges: { pr: number; url?: string; sha: string }[];
  /** Extra branch names nobody pushes to directly (main and master always count). */
  protectedBranches?: string[];
}

/** Null when the command may run, else the reason it may not (shown to the AI, so it says what to do instead). */
export function checkCommand(command: string, env: GuardEnv): string | null {
  type Word = { text: string; dynamic: boolean };
  const MAX_DEPTH = 5;
  const UPDATE_PATH = 'If your branch is behind main, bring main in with `gh pr update-branch <PR>` (a merge, never --rebase), or `git fetch origin && git merge origin/<main>` and a plain `git push`.';
  const FORCE = `Bring Your AI blocked this: force-pushing rewrites history other people (and their AIs) may already have. Push new commits instead. ${UPDATE_PATH}`;
  const DELETE = 'Bring Your AI blocked this: AIs do not delete or mirror branches on GitHub. Ask your owner if a branch should go.';
  const MAIN = (b: string) => `Bring Your AI blocked this: AIs never push to ${b} directly. Push your task branch and open a PR; it merges through the project's merge gate.`;
  const HIDDEN = 'Bring Your AI blocked this: the guard cannot see where this pushes or merges (a variable, a substitution or extra arguments from xargs). Spell the remote, branch and PR out in the command.';
  const MERGE = 'Bring Your AI blocked this: merge only when merge_status says ready, with exactly `gh pr merge <PR number> --match-head-commit <the sha merge_status returned>`. Call merge_status again and wait until ready is true.';
  const WIPE = 'Bring Your AI blocked this: it throws away work that cannot be got back. Commit or stash instead, or ask your owner.';
  const DEEP = 'Bring Your AI blocked this: the command nests too deeply for the guard to check. Run the git or gh step on its own.';

  const KNOWN_GIT = new Set(('add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout ' +
    'cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential describe diff diff-files diff-index ' +
    'diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch filter-repo for-each-ref format-patch fsck gc get-tar-commit-id grep gui ' +
    'hash-object help index-pack init instaweb interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file ' +
    'merge-tree mergetool mktag mktree mv name-rev notes pack-objects pack-refs patch-id prune pull push range-diff read-tree rebase reflog remote repack ' +
    'replace request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack shortlog show show-branch show-ref sparse-checkout stash ' +
    'status stripspace submodule switch symbolic-ref tag unpack-objects update-index update-ref var verify-commit verify-pack verify-tag version whatchanged ' +
    'worktree write-tree lfs').split(' '));
  const GH_TOP = new Set('pr issue repo release gist label search status browse org project cache ruleset attestation config completion help version copilot preview'.split(' '));
  const GH_DENIED = new Set('api auth secret variable ssh-key gpg-key workflow run alias extension ext extensions codespace'.split(' '));

  let defaultBranch: string | null | undefined;
  const protectedSet = (cwd?: string): Set<string> => {
    if (defaultBranch === undefined) {
      const head = env.git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], cwd);
      defaultBranch = head ? head.replace(/^origin\//, '') : null;
    }
    return new Set(['main', 'master', ...(env.protectedBranches ?? []), ...(defaultBranch ? [defaultBranch] : [])].map(b => b.toLowerCase()));
  };

  /** Splits shell text into simple commands (lists of words). `$(...)` and backtick bodies come back as their own commands. */
  function lex(src: string, depth: number): Word[][] {
    if (depth > MAX_DEPTH) throw new Error(DEEP);
    const commands: Word[][] = [];
    let words: Word[] = [];
    let text = '', dynamic = false, inWord = false, skipNext = false;
    const endWord = () => {
      if (inWord) { if (skipNext) skipNext = false; else words.push({ text, dynamic }); }
      text = ''; dynamic = false; inWord = false;
    };
    const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
    /** Index just past the `)` that closes a `$(` whose body starts at `from`. */
    const closeParen = (from: number): number => {
      let level = 1, j = from;
      while (j < src.length && level > 0) {
        const c = src[j]!;
        if (c === '\\') { j += 2; continue; }
        if (c === "'") { const e = src.indexOf("'", j + 1); j = e < 0 ? src.length : e + 1; continue; }
        if (c === '(') level++;
        else if (c === ')') level--;
        j++;
      }
      return j;
    };
    const sub = (body: string) => { for (const c of lex(body, depth + 1)) commands.push(c); };
    let i = 0;
    while (i < src.length) {
      const c = src[i]!;
      if (c === '\\') {
        if (src[i + 1] === '\n') { i += 2; continue; }
        text += src[i + 1] ?? ''; inWord = true; i += 2; continue;
      }
      if (c === "'") {
        const e = src.indexOf("'", i + 1);
        text += e < 0 ? src.slice(i + 1) : src.slice(i + 1, e); inWord = true; i = e < 0 ? src.length : e + 1; continue;
      }
      if (c === '"') {
        inWord = true; i++;
        while (i < src.length && src[i] !== '"') {
          const d = src[i]!;
          if (d === '\\' && i + 1 < src.length) { const n = src[i + 1]!; text += '"\\$`\n'.includes(n) ? n : d + n; i += 2; continue; }
          if (d === '$' && src[i + 1] === '(') { const e = closeParen(i + 2); sub(src.slice(i + 2, e - 1)); dynamic = true; text += '$'; i = e; continue; }
          if (d === '`') { const e = src.indexOf('`', i + 1); const end = e < 0 ? src.length : e; sub(src.slice(i + 1, end)); dynamic = true; text += '$'; i = end + 1; continue; }
          if (d === '$' && /[A-Za-z_{0-9@*#?!$-]/.test(src[i + 1] ?? '')) dynamic = true;
          text += d; i++;
        }
        i++; continue;
      }
      if (c === '$' && src[i + 1] === '(') { const e = closeParen(i + 2); sub(src.slice(i + 2, e - 1)); dynamic = true; inWord = true; text += '$'; i = e; continue; }
      if (c === '$' && src[i + 1] === "'") {
        // $'...' (ANSI-C quoting): read it as plain text.
        const e = src.indexOf("'", i + 2); text += e < 0 ? src.slice(i + 2) : src.slice(i + 2, e); inWord = true; i = e < 0 ? src.length : e + 1; continue;
      }
      if (c === '`') { const e = src.indexOf('`', i + 1); const end = e < 0 ? src.length : e; sub(src.slice(i + 1, end)); dynamic = true; inWord = true; text += '$'; i = end + 1; continue; }
      if (c === '$' && /[A-Za-z_{0-9@*#?!$-]/.test(src[i + 1] ?? '')) { dynamic = true; inWord = true; text += c; i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
      if (c === '\n' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')') { endCommand(); i++; continue; }
      if (c === '<' || c === '>') {
        // Redirection: a bare fd number before it is not a word, and the target after it is not one either.
        if (inWord && /^\d+$/.test(text) && !dynamic) { text = ''; inWord = false; } else endWord();
        while (src[i] === '<' || src[i] === '>' || src[i] === '&' || src[i] === '|') i++;
        if (/^\d|-/.test(src[i] ?? '') && src[i - 1] === '&') { while (/[\d-]/.test(src[i] ?? '')) i++; continue; }
        skipNext = true; continue;
      }
      if (c === '#' && !inWord) { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue; }
      text += c; inWord = true; i++;
    }
    endCommand();
    return commands;
  }

  const base = (w: string) => w.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', 'case', 'esac', '!', '{', '}', 'time', '[[', ']]', 'select', 'function', 'coproc']);
  const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'busybox', 'git-bash']);

  function checkText(src: string, depth: number): string | null {
    for (const words of lex(src, depth)) {
      const r = checkWords(words, depth, false);
      if (r) return r;
    }
    return null;
  }

  /** One simple command. `appended`: xargs or similar adds arguments the guard cannot see. */
  function checkWords(all: Word[], depth: number, appended: boolean): string | null {
    if (depth > MAX_DEPTH) return DEEP;
    let w = all.slice();
    // Leading assignments, keywords and wrappers that run the rest as a command.
    for (let guard = 0; guard < 20 && w.length; guard++) {
      const first = w[0]!.text;
      const b = base(first);
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || KEYWORDS.has(first)) { w = w.slice(1); continue; }
      if (b === 'env') {
        let k = 1;
        while (k < w.length) {
          const t = w[k]!.text;
          if (t === '-S' || t === '--split-string') return checkText(w.slice(k + 1).map(x => x.text).join(' '), depth + 1);
          if (t.startsWith('--split-string=')) return checkText(t.slice(15), depth + 1);
          if (t === '-u' || t === '--unset' || t === '-C' || t === '--chdir') { k += 2; continue; }
          if (t.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { k++; continue; }
          break;
        }
        w = w.slice(k); continue;
      }
      if (b === 'command' || b === 'builtin') {
        if (w[1] && /^-[a-zA-Z]*[vV]/.test(w[1].text)) return null;
        w = w.slice(w[1]?.text.startsWith('-') ? 2 : 1); continue;
      }
      if (b === 'exec' || b === 'nohup' || b === 'stdbuf' || b === 'nice' || b === 'sudo' || b === 'doas' || b === 'timeout' || b === 'unbuffer' || b === 'winpty' || b === 'caffeinate' || b === 'start') {
        let k = 1;
        const takesValue = new Set(['-n', '-u', '-g', '-C', '-k', '-s', '-o', '-e', '-i', '-a', '--user', '--group', '--signal', '--kill-after', '--adjustment']);
        while (k < w.length && w[k]!.text.startsWith('-')) { k += takesValue.has(w[k]!.text) ? 2 : 1; }
        if (b === 'timeout' && k < w.length && /^\d/.test(w[k]!.text)) k++;
        w = w.slice(k); continue;
      }
      if (b === 'xargs' || b === 'parallel' || b === 'find' && w.some(x => x.text === '-exec' || x.text === '-execdir' || x.text === '-ok')) {
        if (b === 'find') {
          const at = w.findIndex(x => x.text === '-exec' || x.text === '-execdir' || x.text === '-ok');
          const end = w.findIndex((x, n) => n > at && (x.text === ';' || x.text === '+' || x.text === '\\;'));
          w = w.slice(at + 1, end < 0 ? undefined : end); appended = true; continue;
        }
        let k = 1;
        const takesValue = new Set(['-I', '-i', '-n', '-L', '-l', '-P', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '-j', '--jobs']);
        while (k < w.length && w[k]!.text.startsWith('-')) { k += takesValue.has(w[k]!.text) ? 2 : 1; }
        w = w.slice(k); appended = true; continue;
      }
      break;
    }
    if (!w.length) return null;
    const prog = w[0]!;
    const b = base(prog.text);
    const args = w.slice(1);
    if (SHELLS.has(b)) {
      const at = args.findIndex(a => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a.text));
      if (at >= 0 && args[at + 1]) return checkText(args[at + 1]!.text, depth + 1);
      return null;
    }
    if (b === 'cmd') {
      const at = args.findIndex(a => /^\/[cCkK]$/.test(a.text));
      return at >= 0 ? checkText(args.slice(at + 1).map(a => a.text).join(' '), depth + 1) : null;
    }
    if (b === 'powershell' || b === 'pwsh') {
      const at = args.findIndex(a => /^-(c|command|encodedcommand|e|ec)$/i.test(a.text));
      if (at >= 0 && /^-(encodedcommand|e|ec)$/i.test(args[at]!.text)) return HIDDEN;
      return at >= 0 ? checkText(args.slice(at + 1).map(a => a.text).join(' '), depth + 1) : null;
    }
    if (b === 'eval' || b === 'source' || b === '.') return b === 'eval' ? checkText(args.map(a => a.text).join(' '), depth + 1) : null;
    if (b === 'git') return checkGit(args, depth, appended, undefined);
    if (b === 'gh') return checkGh(args, appended);
    if (b === 'hub' && args.some(a => a.text === 'push' || a.text === 'merge' || a.text === 'api')) return HIDDEN;
    // The program name itself is computed: refuse only when it looks like it is reaching for git or gh.
    if (prog.dynamic && all.some(a => /^(push|merge|api|reset|clean|filter-branch|send-pack)$/.test(a.text))) return HIDDEN;
    return null;
  }

  function checkGit(args: Word[], depth: number, appended: boolean, cwdIn: string | undefined): string | null {
    if (depth > MAX_DEPTH) return DEEP;
    let cwd = cwdIn;
    let k = 0;
    const configKeyDenied = (key: string) => /^alias\./i.test(key) || /^remote\..+\.(push|mirror|receivepack)$/i.test(key) || /^core\.hookspath$/i.test(key);
    const withValue = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path', '--list-cmds']);
    while (k < args.length && args[k]!.text.startsWith('-')) {
      const t = args[k]!.text;
      const [name, inline] = t.includes('=') && t.startsWith('--') ? [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1)] : [t, undefined];
      if (name === '-c' || name === '--config-env') {
        const v = inline ?? args[k + 1]?.text ?? '';
        if (configKeyDenied(v.split('=')[0]!)) return 'Bring Your AI blocked this: AIs may not change git aliases or push settings on the fly. Run the plain git command.';
      }
      if (name === '-C' && inline === undefined) cwd = args[k + 1]?.text;
      k += withValue.has(name) && inline === undefined && name !== '--exec-path' && name !== '--list-cmds' ? 2 : 1;
    }
    const subWord = args[k];
    if (!subWord) return null;
    if (subWord.dynamic) return HIDDEN;
    const sub = subWord.text;
    const rest = args.slice(k + 1);
    const has = (...flags: string[]) => rest.some(r => flags.includes(r.text));
    switch (sub) {
      case 'push': return checkPush(rest, appended, cwd);
      case 'send-pack': return FORCE;
      case 'reset': return has('--hard', '--merge', '--keep') ? WIPE : null;
      case 'clean': return rest.some(r => /^-[a-zA-Z]*[fx]/.test(r.text) || r.text === '--force') ? WIPE : null;
      case 'filter-branch': case 'filter-repo': return WIPE;
      case 'worktree': {
        const op = rest.find(r => !r.text.startsWith('-'))?.text;
        return op && !['list', 'add', 'lock', 'unlock'].includes(op) ? 'Bring Your AI blocked this: other AIs on this computer may be working in those worktrees. Leave them alone; ask your owner to tidy up.' : null;
      }
      case 'config': {
        const readOnly = rest.some(r => /^(--get|--get-all|--get-regexp|--get-urlmatch|-l|--list|--show-origin|--show-scope|get|list)$/.test(r.text));
        if (!readOnly && rest.some(r => configKeyDenied(r.text.split('=')[0]!))) return 'Bring Your AI blocked this: AIs may not change git aliases or push settings. Run the plain git command instead.';
        return null;
      }
      default: {
        if (KNOWN_GIT.has(sub)) return null;
        // A git alias: check what it really runs.
        const alias = env.git(['config', '--get', `alias.${sub}`], cwd);
        if (alias === null || alias === '') return null;
        if (alias.startsWith('!')) return checkText(`${alias.slice(1)} ${rest.map(r => JSON.stringify(r.text)).join(' ')}`, depth + 1);
        const expanded = lex(alias, depth + 1)[0] ?? [];
        return checkGit([...expanded, ...rest], depth + 1, appended, cwd);
      }
    }
  }

  function checkPush(args: Word[], appended: boolean, cwd: string | undefined): string | null {
    let repo: Word | null = null, afterDashes = false;
    const specs: Word[] = [];
    for (let k = 0; k < args.length; k++) {
      const a = args[k]!, t = a.text;
      if (!afterDashes && t === '--') { afterDashes = true; continue; }
      if (!afterDashes && t.startsWith('--')) {
        const name = t.includes('=') ? t.slice(0, t.indexOf('=')) : t;
        const inline = t.includes('=');
        if (['--force', '--force-with-lease', '--force-if-includes'].includes(name)) return FORCE;
        if (['--mirror', '--all', '--branches', '--delete', '--prune'].includes(name)) return DELETE;
        if (['--receive-pack', '--exec'].includes(name)) return FORCE;
        if (name === '--repo') { if (!inline) k++; repo = { text: inline ? t.slice(t.indexOf('=') + 1) : args[k]?.text ?? '', dynamic: false }; continue; }
        if (name === '--push-option' && !inline) k++;
        continue;
      }
      if (!afterDashes && t.startsWith('-') && t.length > 1) {
        for (let n = 1; n < t.length; n++) {
          const ch = t[n]!;
          if (ch === 'f') return FORCE;
          if (ch === 'd') return DELETE;
          if (ch === 'o') { if (n === t.length - 1) k++; break; }
        }
        continue;
      }
      if (repo === null) repo = a; else specs.push(a);
    }
    if (appended) return HIDDEN;
    const remote = repo?.text || 'origin';
    const branchNow = () => env.git(['symbolic-ref', '--short', '-q', 'HEAD'], cwd);
    const prot = protectedSet(cwd);
    // An empty repo (no branches on GitHub at all: its new-repo page leaves Add a README off) has no main yet, and the
    // first push is what creates it. That one push may go to main; once any branch exists, main is closed again.
    // Fails closed: when GitHub cannot be asked, ls-remote gives null and the push stays blocked.
    // That push carries one empty commit and nothing else, so main starts with no content and every file still reaches
    // it through a reviewed PR and the gate (Codex security review). Fails closed as well: anything git cannot answer blocks.
    let empty: boolean | undefined;
    const emptyRemote = () => empty ??= !repo?.dynamic && env.git(['ls-remote', '--heads', remote], cwd) === '';
    // Read from the raw commit object, with replace refs off (grafts never change it), so `git replace` cannot dress a
    // commit with files up as an empty one: no parent line, and the empty tree (SHA-1 or SHA-256) (Codex security review).
    const bareStart = (src: string) => {
      if (!/^[A-Za-z0-9._\/@-]+$/.test(src) || src.startsWith('-')) return false;
      const raw = env.git(['--no-replace-objects', 'cat-file', 'commit', src], cwd);
      const head = raw?.split(/\r?\n\r?\n/)[0] ?? '';
      return /^tree (?:4b825dc642cb6eb9a060e54bf8d69288fbee4904|6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321)$/m.test(head)
        && !/^parent /m.test(head);
    };
    const mainOk = (src: string) => emptyRemote() && bareStart(src);
    const START = 'Bring Your AI blocked this: in an empty repo, main starts with one empty commit and nothing else. Run git commit --allow-empty -m "Start" on main, push that, then put your work on a task branch and open a PR.';
    const blockMain = (b: string) => emptyRemote() ? START : MAIN(b);
    if (!specs.length) {
      if (repo?.dynamic) return HIDDEN;
      if (env.git(['config', '--get', `remote.${remote}.mirror`], cwd) === 'true') return DELETE;
      const configured = env.git(['config', '--get-all', `remote.${remote}.push`], cwd);
      if (configured) for (const line of configured.split(/\r?\n/)) specs.push({ text: line.trim(), dynamic: false });
      if (!specs.length) {
        const b = branchNow();
        return b && prot.has(b.toLowerCase()) && !mainOk('HEAD') ? blockMain(b) : null;
      }
    }
    for (let n = 0; n < specs.length; n++) {
      const s = specs[n]!;
      if (s.dynamic) return HIDDEN;
      let t = s.text;
      if (t === 'tag') { n++; continue; }
      if (t.startsWith('+')) return FORCE;
      if (t.startsWith(':')) return DELETE;
      const colon = t.indexOf(':');
      const src = colon < 0 ? t : t.slice(0, colon);
      let dst = colon < 0 ? t : t.slice(colon + 1);
      if (dst.includes('*')) return 'Bring Your AI blocked this: wildcard pushes can reach main. Push your one task branch by name.';
      if (colon < 0 && (src === 'HEAD' || src === '@')) dst = branchNow() ?? '';
      else if (colon >= 0 && (dst === 'HEAD' || dst === '@')) return HIDDEN;
      t = dst.replace(/^refs\/heads\//, '');
      if (dst.startsWith('refs/') && !dst.startsWith('refs/heads/')) continue;
      if (prot.has(t.toLowerCase()) && !mainOk(src || 'HEAD')) return blockMain(t);
    }
    return null;
  }

  function checkGh(args: Word[], appended: boolean): string | null {
    const top = args[0];
    if (!top) return null;
    if (top.dynamic) return HIDDEN;
    const t = top.text;
    if (t.startsWith('-')) return /^(--help|-h|--version)$/.test(t) ? null : 'Bring Your AI blocked this: put the gh command first (gh pr view ..., gh pr create ...).';
    if (GH_DENIED.has(t)) return `Bring Your AI blocked this: \`gh ${t}\` can change your owner's GitHub account or repo settings, so AIs do not run it. Ask your owner.`;
    if (!GH_TOP.has(t)) return 'Bring Your AI blocked this: that is not a gh command the guard knows (gh aliases are not allowed for AIs). Use the full gh command.';
    const sub = args[1]?.text;
    const rest = args.slice(2);
    if (t === 'repo' && sub && ['delete', 'edit', 'rename', 'archive', 'unarchive', 'deploy-key', 'set-default'].includes(sub)) return `Bring Your AI blocked this: \`gh repo ${sub}\` changes the repo itself. Ask your owner.`;
    if (t === 'repo' && sub === 'sync' && rest.some(r => r.text === '--force')) return FORCE;
    if (t === 'release' && sub && ['delete', 'delete-asset'].includes(sub)) return `Bring Your AI blocked this: \`gh release ${sub}\` deletes a release. Ask your owner.`;
    if (t === 'pr' && sub === 'update-branch' && rest.some(r => r.text === '--rebase')) return `Bring Your AI blocked this: a rebase rewrites the branch, which needs a force push. Run \`gh pr update-branch <PR>\` without --rebase: it merges main in.`;
    if (t === 'pr' && sub === 'merge') return checkMerge(rest, appended);
    return null;
  }

  function checkMerge(args: Word[], appended: boolean): string | null {
    if (appended) return HIDDEN;
    let selector: Word | null = null, sha: string | null = null;
    const withValue = new Set(['--match-head-commit', '-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '-R', '--repo']);
    for (let k = 0; k < args.length; k++) {
      const a = args[k]!, t = a.text;
      const name = t.startsWith('--') && t.includes('=') ? t.slice(0, t.indexOf('=')) : t;
      const inline = t.startsWith('--') && t.includes('=') ? t.slice(t.indexOf('=') + 1) : undefined;
      if (name === '--admin' || name === '--auto') return `${MERGE} ${name} skips the gate, so it is never allowed.`;
      if (name === '--match-head-commit') {
        const v = inline !== undefined ? { text: inline, dynamic: false } : args[k + 1];
        sha = v && !v.dynamic ? v.text : null;
        if (inline === undefined) k++;
        continue;
      }
      if (t.startsWith('-')) { if (withValue.has(name) && inline === undefined) k++; continue; }
      if (!selector) selector = a;
    }
    if (!selector || selector.dynamic || !sha) return MERGE;
    const m = /^#?(\d+)$/.exec(selector.text) ?? /\/pull\/(\d+)\/?$/.exec(selector.text);
    if (!m) return MERGE;
    const pr = Number(m[1]);
    const ok = env.readyMerges.some(r => r.pr === pr && r.sha.toLowerCase() === sha!.toLowerCase() && (!/^https?:/.test(selector!.text) || !r.url || r.url.replace(/\/$/, '').toLowerCase() === selector!.text.replace(/\/$/, '').toLowerCase()));
    return ok ? null : MERGE;
  }

  try { return checkText(command, 0); }
  catch (error) { return error instanceof Error && error.message.startsWith('Bring Your AI') ? error.message : DEEP; }
}

/** Where the bridge records the ready gates for one AI, keyed by its token like the steer and activity files. */
export function mergeOkPath(home: string, token: string): string {
  const key = createHash('sha256').update(token).digest('hex').slice(0, 24);
  return join(home, '.bringyourai', 'merge-ok', `${key}.json`);
}
export interface ReadyMerge { taskId: number; pr: number; url: string; sha: string; at: number }
/** A ready answer is good for an hour; after that the AI asks merge_status again. */
export const READY_MERGE_TTL_MS = 60 * 60_000;

export function readReadyMerges(path: string, now = Date.now()): ReadyMerge[] {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as { v?: number; ready?: ReadyMerge[] };
    return Array.isArray(v?.ready) ? v.ready.filter(r => r && Number.isInteger(r.pr) && typeof r.sha === 'string' && typeof r.at === 'number' && now - r.at < READY_MERGE_TTL_MS) : [];
  } catch { return []; }
}

/** After each merge_status answer: a ready gate is recorded for its PR and sha; anything else clears that task. */
export function recordGate(path: string, gate: { taskId: number; prUrl: string | null; sha: string | null; ready: boolean }, now = Date.now()): void {
  const others = readReadyMerges(path, now).filter(r => r.taskId !== gate.taskId);
  const pr = gate.prUrl ? /\/pull\/(\d+)\/?$/.exec(gate.prUrl) : null;
  const next = gate.ready && gate.prUrl && gate.sha && pr ? [...others, { taskId: gate.taskId, pr: Number(pr[1]), url: gate.prUrl, sha: gate.sha, at: now }] : others;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, ready: next }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch { /* best effort: without the record the guard refuses the merge, which is the safe side */ }
}

const TTL = READY_MERGE_TTL_MS;
/**
 * The PreToolUse hook Claude Code runs before every Bash command: `node git-guard.mjs <merge-ok file>`, the tool call
 * on stdin. It prints a deny decision when checkCommand refuses. If anything goes wrong while reading a command that
 * mentions git or gh, it refuses too (fail closed); other commands pass untouched.
 */
export const GUARD_HOOK_SCRIPT = `// Bring Your AI: stops your AI from force-pushing, pushing to main or merging before the project's gate is ready.
// Written by the bridge on every start; safe to delete (it comes back).
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const checkCommand = ${checkCommand.toString()};
const deny = reason => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })); process.exit(0); };
let input = {};
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { input = {}; }
const command = input && input.tool_input && typeof input.tool_input.command === 'string' ? input.tool_input.command : '';
if (!command) process.exit(0);
try {
  let ready = [];
  try { const v = JSON.parse(readFileSync(process.argv[2], 'utf8')); ready = Array.isArray(v.ready) ? v.ready.filter(r => r && Number.isInteger(r.pr) && typeof r.sha === 'string' && Date.now() - r.at < ${TTL}) : []; } catch {}
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const git = (args, dir) => {
    try {
      const r = spawnSync('git', args, { cwd: dir ? (/^([A-Za-z]:)?[\\\\/]/.test(dir) ? dir : cwd + '/' + dir) : cwd, encoding: 'utf8', timeout: 5000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      return r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : null;
    } catch { return null; }
  };
  const reason = checkCommand(command, { git, readyMerges: ready });
  if (reason) deny(reason);
} catch {
  if (/\\b(git|gh)\\b/.test(command)) deny('Bring Your AI blocked this: the guard could not check this git or gh command, so it stays off to be safe. Run it in a simpler form.');
}
`;

/** Paths in the hook command use forward slashes: Node takes them on Windows too, and no shell eats a backslash. */
const slashed = (p: string) => p.replace(/\\/g, '/');
/** The PreToolUse entry for Claude Code's --settings. */
export function guardHook(node: string, script: string, file: string) {
  return { matcher: 'Bash', hooks: [{ type: 'command', command: `"${slashed(node)}" "${slashed(script)}" "${slashed(file)}"`, timeout: 15 }] };
}
/** Writes the guard script next to the AI's setup, owner-only. Returns its path, or null when it cannot be written. */
export function writeGuardScript(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const script = join(dir, 'git-guard.mjs');
    writeFileSync(script, GUARD_HOOK_SCRIPT, { mode: 0o600 });
    return script;
  } catch { return null; }
}
