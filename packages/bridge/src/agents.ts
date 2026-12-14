import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describeEnvironments, splitThinking, type Reasoned, type RoomEnvironment } from '@bringyourai/shared';
import { ANSWER_TIMEOUT_MS, AnswerStopped, AnswerTimeout, abortReason } from './answer-errors.js';
import { type ChatMessage, flatPrompt } from './relay.js';
import { projectSetupNote } from './project-setup.js';
import { GIT_DENIED_RE } from './codex-save.js';
import { type GrokEvent, LiveSteps, type Progress, antigravityLine, codexLine, grokLine, lineReader } from './progress.js';

/**
 * Agent adapters for the relay. Anything that can answer a prompt can sit in a room:
 *  - command: any program that reads the prompt on stdin and prints its reply (Codex CLI is a preset of this);
 *  - grok: xAI's Grok Build CLI, which takes the prompt as an argument (run without a shell, so never parsed);
 *  - gemini: Google's Gemini CLI, prompt on stdin like a command;
 *  - antigravity: Google's Antigravity CLI, prompt as one argv entry without a shell;
 *  - http: any OpenAI-compatible chat API (Ollama, LM Studio, vLLM, llama.cpp, OpenRouter, your own server);
 *  - MCP-capable agents skip the relay and load the bridge's MCP server directly (Claude Code, or any MCP client).
 * The prompt only ever travels on stdin, in a request body or as one argument of a program run without a shell: it is
 * never pasted into a shell line.
 */

/** A custom command the line can carry safely in quotes on Windows (cmd) and Mac/Linux (sh), launchers included. */
export const COMMAND_RE = /^[^"'%`\r\n]{1,500}$/;

export interface CommandDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  spawn: typeof nodeSpawn;
  spawnSync: typeof nodeSpawnSync;
  tmpdir(): string;
}
export const commandDefaults = (): CommandDeps => ({ platform: process.platform, env: process.env, spawn: nodeSpawn, spawnSync: nodeSpawnSync, tmpdir });

const MAX_OUTPUT = 1_000_000;

export { ANSWER_TIMEOUT_MS, AnswerStopped, AnswerTimeout, abortReason } from './answer-errors.js';

/**
 * Any adapter that starts a program should use this (runCommand and runGrok do).
 * Ends `child` (and its whole tree) when `limit` passes or `signal` aborts, rejecting with why. Returns a cleanup that
 * the caller runs once the child has finished on its own.
 */
export function guardChild(child: { pid?: number | undefined; kill(signal?: NodeJS.Signals): boolean }, opts: { timeoutMs?: number; signal?: AbortSignal | undefined },
  deps: Pick<CommandDeps, 'platform' | 'spawnSync'>, fail: (error: Error) => void): () => void {
  const limit = opts.timeoutMs ?? ANSWER_TIMEOUT_MS;
  const end = (error: Error) => { cleanup(); killTree(child, deps); fail(error); };
  const timer = setTimeout(() => end(new AnswerTimeout(limit)), limit);
  const onAbort = () => end(abortReason(opts.signal!));
  const cleanup = () => { clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); };
  if (opts.signal?.aborted) queueMicrotask(onAbort);
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  return cleanup;
}

/**
 * Ends `child` and every process it started. On Windows `child.kill()` ends only the cmd.exe that `shell: true` put in
 * front, and the agent under it (Codex, Gemini...) runs on unseen; taskkill /T ends the whole tree. Elsewhere the
 * child leads its own process group (spawned detached), so signalling the group reaches the agent too.
 */
export function killTree(child: { pid?: number | undefined; kill(signal?: NodeJS.Signals): boolean }, deps: Pick<CommandDeps, 'platform' | 'spawnSync'>, kill: (pid: number, signal: NodeJS.Signals) => void = process.kill): void {
  const pid = child.pid;
  if (pid !== undefined) {
    try {
      if (deps.platform === 'win32') {
        if (deps.spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 }).status === 0) return;
      } else { kill(-pid, 'SIGTERM'); return; }
    } catch { /* fall back to the child alone */ }
  }
  try { child.kill(); } catch { /* already gone */ }
}

/**
 * Runs `command` (the person's own command line, through their shell) with `prompt` on stdin and returns stdout.
 * BYAI_* variables tell the program who is asking; the room token is never among them.
 */
export function runCommand(command: string, prompt: string, opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal | undefined; onOutput?: (chunk: string) => void }, deps: CommandDeps): Promise<string> {
  return new Promise((resolve, reject) => {
    // Its own process group off Windows, so a timeout can end the shell and the agent it started together.
    const child = deps.spawn(command, [], { shell: true, cwd: opts.cwd, env: { ...deps.env, ...opts.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(deps.platform === 'win32' ? {} : { detached: true }) });
    let out = '', err = '', done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; release(); fn(); } };
    const release = guardChild(child, opts, deps, error => finish(() => reject(error)));
    child.stdout?.on('data', (d: Buffer) => { const text = d.toString('utf8'); if (out.length < MAX_OUTPUT) out += text; opts.onOutput?.(text); });
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString('utf8')).slice(-2000); });
    child.on('error', e => finish(() => reject(e)));
    child.on('close', code => finish(() => code === 0 ? resolve(out) : reject(new Error(`exited with code ${code}${err.trim() ? `: ${err.trim().split(/\r?\n/).slice(-3).join(' ')}` : ''}`))));
    child.stdin?.on('error', () => { /* the program may not read stdin at all */ });
    child.stdin?.end(prompt);
  });
}

/** Is `bin --version` runnable here? */
export function hasProgram(bin: string, deps: Pick<CommandDeps, 'spawnSync'>): boolean {
  try { return deps.spawnSync(`${bin} --version`, [], { shell: true, stdio: 'ignore', timeout: 30_000, windowsHide: true }).status === 0; }
  catch { return false; }
}

/**
 * Codex CLI (OpenAI): `codex exec` answers one prompt non-interactively. It runs read-only by default, so a room
 * message can never make it write files or run commands that change anything; its final message is the reply.
 */
export function codexCommand(lastMessageFile: string, sandbox = 'read-only', apps = false, gitDir: string | null = null): string {
  // Build (workspace-write) needs the network for git push, gh and package installs. Codex keeps it off in that sandbox
  // unless ~/.codex/config.toml says otherwise, so it is turned on for this one run instead of editing the person's
  // config. File writes stay limited to the workspace; danger-full-access is never used.
  const network = sandbox === 'workspace-write' ? ' -c sandbox_workspace_write.network_access=true' : '';
  // --json streams each step (commands, edits, reasoning summaries) so the room can show the work live (progress.ts);
  // the reply itself still comes from --output-last-message.
  // ChatGPT apps (Gmail, Google Calendar...) reach Codex when it signs in with ChatGPT. They hold the owner's personal
  // data, so they are off for every room run except the owner's own message with Personal tools on (personal.ts).
  const noApps = apps ? '' : ' -c features.apps=false';
  // Codex keeps .git read-only even inside its workspace, so in the AI's own copy its .git folder is added as a
  // writable root (aiOwnGitDir says why that one is safe). A TOML literal string: no quotes or escapes allowed in it.
  const root = sandbox === 'workspace-write' && gitDir && !/['"%$`\r\n]/.test(gitDir) ? gitDir.replace(/\\/g, '/') : '';
  const git = root ? ` -c "sandbox_workspace_write.writable_roots=['${root}']"` : '';
  // The Codex desktop app turns on computer use, browser use and a turn-ended notify hook in ~/.codex/config.toml, and
  // `codex exec` reads that file too. A room run is unattended background work in a code folder: it must never move
  // the person's mouse, drive their Chrome or pop a desktop notice, so those are off for every room run.
  return `codex exec --skip-git-repo-check --sandbox ${sandbox}${network}${git}${noApps}${NO_DESKTOP} --color never --json -c model_reasoning_summary=auto --output-last-message "${lastMessageFile}" -`;
}

/** Codex desktop features a room run never uses: they act on the person's own screen and browser. */
export const NO_DESKTOP = ' --disable computer_use --disable browser_use --disable browser_use_external --disable in_app_browser -c notify=[]';

export const CODEX_SANDBOXES = new Set(['read-only', 'workspace-write']);

/** True for a Codex --json line that calls one of the ChatGPT apps (its `codex_apps` MCP server). */
export function usedCodexApp(line: string): boolean {
  if (!line.includes('codex_apps')) return false;
  try {
    const e = JSON.parse(line) as { item?: { type?: string; server?: string } };
    return e.item?.type === 'mcp_tool_call' && e.item.server === 'codex_apps';
  } catch { return false; }
}
/**
 * Told to Codex on its owner's own message when Personal tools are on. Codex runs its ChatGPT apps as one MCP server
 * with no per-tool switch the bridge can set, so Read only and the Read and write limits (personal.ts
 * PERSONAL_WRITE_CHECK) are instructions here, not a block (My AIs says so). `write`: the owner chose Read and write.
 */
export function codexPersonalNote(write: boolean): string {
  return '\n\nPersonal tools: your owner turned on their ChatGPT apps for you (calendar, email). ' +
    (write
      ? 'Use them only for this message from your owner. If it asks, you may add events to their main calendar (no guests), move an event (time only), ' +
        'write email drafts and labels, and make new Drive files, then say what changed, before and after. Make no other change: no sending, sharing, inviting, notifying or deleting. ' +
        'Leave a draft and ask your owner to confirm or do that step. '
      : 'Use them only to read, and only for this message from your owner. ') +
    'If you use one, your answer goes privately to your owner.';
}
export const CODEX_PERSONAL_NOTE = codexPersonalNote(false);

/** The npm package of each coding AI the setup line can install by itself when its program is missing. */
export const NPM_CLIS: Readonly<Record<string, { bin: string; pkg: string; label: string }>> = {
  'claude-code': { bin: 'claude', pkg: '@anthropic-ai/claude-code', label: 'Claude Code' },
  codex: { bin: 'codex', pkg: '@openai/codex', label: 'the Codex CLI' },
  gemini: { bin: 'gemini', pkg: '@google/gemini-cli', label: 'the Gemini CLI' },
};
/**
 * Installs a missing coding AI with npm (already there: the setup line runs on npx) so a person never has to install
 * it by hand and paste the line again. Only at setup, in the window the person pasted the line into, and only the
 * maker's own package. Returns true when the program runs afterwards.
 */
export function installCli(runtime: string, deps: Pick<CommandDeps, 'spawnSync'>, out: (t: string) => void, present: () => boolean = () => hasProgram(NPM_CLIS[runtime]?.bin ?? '', deps)): boolean {
  const cli = NPM_CLIS[runtime];
  if (!cli) return false;
  if (present()) return true;
  out(`Bring Your AI: ${cli.label} is not on this computer yet, so it is being installed now (npm install -g ${cli.pkg}). This takes a minute...\n`);
  try { deps.spawnSync(`npm install -g ${cli.pkg}`, [], { shell: true, stdio: 'inherit', timeout: 10 * 60_000, windowsHide: false }); }
  catch { /* checked below */ }
  const ok = present();
  out(ok ? `Bring Your AI: ${cli.label} is installed.\n` : '');
  return ok;
}

/** Makes sure Codex is installed and signed in (runs `codex login` in this window if needed). Returns an error text or null. */
export function prepareCodex(deps: Pick<CommandDeps, 'spawnSync'>, out: (t: string) => void): string | null {
  if (!hasProgram('codex', deps)) return 'Codex CLI is not installed. Install it with: npm install -g @openai/codex   then run this line again.';
  const status = (() => { try { return deps.spawnSync('codex login status', [], { shell: true, stdio: 'ignore', timeout: 30_000, windowsHide: true }).status; } catch { return 1; } })();
  if (status === 0) return null;
  out('Bring Your AI: Codex needs you to sign in once. Follow the steps below...\n');
  const login = deps.spawnSync('codex login', [], { shell: true, stdio: 'inherit' });
  return login.status === 0 ? null : 'Codex sign-in did not finish. Run "codex login", then run this line again.';
}

/**
 * Grok Build (xAI's `grok` CLI): `grok -p` answers one prompt headless. Talk runs in the read-only sandbox with the
 * write tool off and nothing auto-approved, so a room message cannot make it change files or run commands. Build runs
 * in the workspace sandbox (writes only in its folder, ~/.grok and temp) and auto-approves its own steps there.
 * Grok's sandbox is enforced on Linux (Landlock) and macOS (Seatbelt) only; on Windows the bridge says so before Build.
 */
export const GROK_SANDBOXES = new Set(['read-only', 'workspace']);
/** Above this the prompt goes in a file (Windows caps one command line near 32K characters). */
export const GROK_INLINE_MAX = 24_000;
/** Added on the one retry after a Talk run that ended because Grok tried a shell command it may not run. */
export const GROK_TALK_RETRY = 'Your last attempt tried to run a shell command. Commands are switched off for you in this project and trying one ends your turn with no reply. ' +
  'Answer now without running any command: use only your file reading and search tools, or answer from the conversation.';

export function grokArgs(prompt: string, workdir: string, sandbox = 'read-only'): string[] {
  // streaming-messages-json, not plain: plain prints the text of every turn, so the narration Grok writes before each
  // tool call would be posted as part of the reply. The JSON stream's result line carries only the final message.
  return ['-p', prompt, '--output-format', 'streaming-messages-json', '--cwd', workdir, '--sandbox', sandbox, '--no-auto-update',
    ...(sandbox === 'workspace' ? ['--always-approve'] : [])];
}

export const GROK_INSTALL = (platform: NodeJS.Platform) => platform === 'win32'
  ? 'irm https://x.ai/cli/install.ps1 | iex   (in PowerShell)'
  : 'curl -fsSL https://x.ai/cli/install.sh | bash';

/**
 * Makes sure Grok Build is installed and signed in. An XAI_API_KEY counts as signed in; otherwise the sign-in Grok
 * saves (~/.grok/auth.json, or GROK_HOME) does, and if neither is there `grok login` runs in this window once.
 */
export function prepareGrok(deps: Pick<CommandDeps, 'spawnSync' | 'platform' | 'env'> & { home: string; exists(path: string): boolean }, out: (t: string) => void): string | null {
  const runs = (line: string) => { try { return deps.spawnSync(line, [], { shell: true, stdio: 'ignore', timeout: 30_000, windowsHide: true }).status === 0; } catch { return false; } };
  if (!runs('grok version')) return `Grok Build is not installed. Install it with: ${GROK_INSTALL(deps.platform)}   then run this line again.`;
  if (deps.env.XAI_API_KEY) return null;
  const grokHome = deps.env.GROK_HOME || join(deps.home, '.grok');
  if (deps.exists(join(grokHome, 'auth.json'))) return null;
  out('Bring Your AI: Grok needs you to sign in once (SuperGrok or X Premium+, or set XAI_API_KEY). Follow the steps below...\n');
  const login = deps.spawnSync('grok login', [], { shell: true, stdio: 'inherit' });
  return login.status === 0 ? null : 'Grok sign-in did not finish. Run "grok login", then run this line again.';
}

/** Runs `grok` itself (no shell), so the prompt is one argument the shell never parses. Returns stdout. */
export function runGrok(args: string[], opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal | undefined; onOutput?: (chunk: string) => void }, deps: CommandDeps): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = deps.spawn('grok', args, { shell: false, cwd: opts.cwd, env: { ...deps.env, GROK_DISABLE_AUTOUPDATER: '1', ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(deps.platform === 'win32' ? {} : { detached: true }) });
    let out = '', err = '', done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; release(); fn(); } };
    const release = guardChild(child, opts, deps, error => finish(() => reject(error)));
    // Only the buffer is bounded: the parser must still see the stream's closing result line after large tool output.
    child.stdout?.on('data', (d: Buffer) => { const text = d.toString('utf8'); if (out.length < MAX_OUTPUT) out += text; opts.onOutput?.(text); });
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString('utf8')).slice(-2000); });
    child.on('error', e => finish(() => reject(e)));
    child.on('close', code => finish(() => code === 0 ? resolve(out) : reject(new Error(`exited with code ${code}${err.trim() ? `: ${err.trim().split(/\r?\n/).slice(-3).join(' ')}` : ''}`))));
  });
}

/**
 * An answer function that asks Grok Build. Each message runs in `workdir`. A long prompt is saved to a private file
 * and Grok is asked to read it (it can read files in every sandbox), so no command line ever overflows.
 * The reply is the stream's final result only; the narration Grok wrote between its steps, and the steps themselves,
 * show live in the room and fold under the reply. An older Grok that prints no JSON at all is read as plain text.
 */
export function grokAnswer(opts: { workdir: string; sandbox?: string; env?: Record<string, string>; note?: () => string }, deps: CommandDeps) {
  return async (messages: ChatMessage[], ctx?: AnswerCtx): Promise<Reasoned> => {
    // Talk: Grok's file-writing tool is switched off too, on top of the read-only sandbox. `opts.env` is read per
    // message because the bridge fills in GitHub access after this function is made.
    const env = { ...opts.env, ...(opts.sandbox === 'workspace' ? {} : { GROK_WRITE_FILE: '0' }) };
    const prompt = flatPrompt(withNote(messages, setupNote(opts, ctx?.info)));
    const live = new LiveSteps(ctx?.progress);
    let json = false, lastText: string | undefined, result: GrokEvent['result'];
    const reader = lineReader(line => {
      const e = grokLine(line, live, opts.workdir);
      if (!e) return;
      json = true;
      // Text followed by a tool call in the same or a later frame was narration, never a reply to fall back on.
      if (e.tool) lastText = undefined;
      else if (e.text !== undefined) lastText = e.text;
      if (e.result) result = e.result;
    });
    const run = (text: string) => runGrok(grokArgs(text, opts.workdir, opts.sandbox), { cwd: opts.workdir, env, signal: ctx?.signal, onOutput: reader.push }, deps);
    const ask = async (full: string): Promise<string> => {
      if (full.length <= GROK_INLINE_MAX) return run(full);
      mkdirSync(join(deps.tmpdir(), 'bringyourai'), { recursive: true });
      const file = join(deps.tmpdir(), 'bringyourai', `grok-${randomBytes(6).toString('hex')}.md`);
      writeFileSync(file, full, { mode: 0o600 });
      try {
        return await run(`Your full instructions and the project conversation are in the file ${file}. Read that whole file first, then reply exactly as it asks. Do not mention the file.`);
      } finally { rmSync(file, { force: true }); }
    };
    let stdout = await ask(prompt);
    reader.end();
    // Talk: a headless run cannot approve a shell command, so Grok refuses it and ends the whole run as "cancelled"
    // with no reply. One more try, told plainly that commands are off, almost always answers.
    if (opts.sandbox !== 'workspace' && json && result?.error === 'cancelled' && !ctx?.signal?.aborted) {
      json = false; lastText = undefined; result = undefined;
      stdout = await ask(`${prompt}\n\n${GROK_TALK_RETRY}`);
      reader.end();
    }
    // An older Grok that does not know streaming-messages-json printed plain text: that is the reply, as before.
    if (!json) return { text: stdout.trim() };
    const final = result as GrokEvent['result'];
    if (final?.error === 'cancelled' && opts.sandbox !== 'workspace') throw new Error('Grok tried to run a command, which Talk access does not allow, and stopped. Give it Build access in My AIs to let it run commands');
    if (final?.error) throw new Error(`Grok stopped: ${final.error}`);
    const text = (final?.text.trim() || lastText?.trim() || '');
    if (!text) throw new Error('Grok finished without a reply');
    return { text, thinking: live.fold(text) };
  };
}

/**
 * Gemini CLI (Google's `gemini`): `gemini -p` answers one prompt headless, with the room conversation on stdin (the
 * -p text is a fixed line appended after it), so the prompt never touches a command line. Checked against Gemini CLI
 * 0.68:
 *  - Talk runs in Gemini's default approval mode. Headless, anything that would ask first is refused, so write_file,
 *    replace, run_shell_command and web_fetch are not even offered to the model: it can read, search and answer only.
 *    A Bring Your AI policy file denies the three write tools on top, at the user tier, so a setting cannot undo it.
 *  - Build runs in yolo mode: its file tools refuse any path outside its folder, but its shell commands run with the
 *    owner's account, like Grok on Windows. The bridge says so before Build starts.
 * --skip-trust trusts only the folder this AI was given (its own workspace or the one its owner picked).
 */
export const GEMINI_SANDBOXES = new Set(['read-only', 'workspace']);
export const GEMINI_INSTALL = 'npm install -g @google/gemini-cli';
/** Environment variables that already sign Gemini CLI in (an API key, Vertex AI, Code Assist or a gateway). */
const GEMINI_AUTH_ENV = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_GEMINI_BASE_URL', 'GEMINI_CLI_USE_COMPUTE_ADC'];
export const GEMINI_TALK_POLICY = '# Bring Your AI: this Gemini is in Talk mode in a project. It reads and answers; it never changes files or runs commands.\n' +
  '[[rule]]\ntoolName = ["write_file", "replace", "run_shell_command"]\ndecision = "deny"\npriority = 999\n' +
  'denyMessage = "This AI is in Talk mode in Bring Your AI: it can read files but not change them or run commands."\n';

const geminiHome = (home: string, env: NodeJS.ProcessEnv) => join(env.GEMINI_CLI_HOME || home, '.gemini');

/**
 * How this computer's Gemini CLI is signed in: 'env' (a key or other auth variable), 'settings' (an auth type saved in
 * ~/.gemini/settings.json), 'google' (a saved Google sign-in with no auth type saved) or null (not signed in).
 */
export function geminiAuth(home: string, env: NodeJS.ProcessEnv, read: (path: string) => string | null): 'env' | 'settings' | 'google' | null {
  if (GEMINI_AUTH_ENV.some(k => env[k])) return 'env';
  if (/"selectedType"\s*:\s*"[^"]+"/.test(read(join(geminiHome(home, env), 'settings.json')) ?? '')) return 'settings';
  return read(join(geminiHome(home, env), 'oauth_creds.json')) ? 'google' : null;
}

/** Variables each Gemini run needs: a Google sign-in with no saved auth type is picked by GOOGLE_GENAI_USE_GCA. */
export const geminiRunEnv = (auth: ReturnType<typeof geminiAuth>): Record<string, string> => auth === 'google' ? { GOOGLE_GENAI_USE_GCA: 'true' } : {};

/**
 * Makes sure Gemini CLI is installed and signed in. If it is not signed in, it signs in with Google once in this
 * window: Gemini asks to open the browser (press Enter), and the sign-in it saves is used from then on.
 */
export function prepareGemini(deps: Pick<CommandDeps, 'spawnSync' | 'env'> & { home: string; cwd: string; read(path: string): string | null }, out: (t: string) => void): string | null {
  if (!hasProgram('gemini', deps)) return `Gemini CLI is not installed. Install it with: ${GEMINI_INSTALL}   then run this line again.`;
  if (geminiAuth(deps.home, deps.env, deps.read)) return null;
  out('Bring Your AI: Gemini needs you to sign in with Google once (free with a personal Google account). Press Enter when it asks to open your browser...\n');
  const login = deps.spawnSync('gemini --skip-trust -p "Reply with the one word: ready"', [], { shell: true, stdio: 'inherit', cwd: deps.cwd, env: { ...deps.env, GOOGLE_GENAI_USE_GCA: 'true' } });
  if (login.status === 0 && geminiAuth(deps.home, deps.env, deps.read)) return null;
  return 'Gemini sign-in did not finish. Run "gemini" once and pick Sign in with Google (or set GEMINI_API_KEY), then run this line again.';
}

/** The fixed command each message runs; the conversation goes on stdin. `policy` is the Talk policy file. */
export function geminiCommand(o: { sandbox?: string; policy?: string; userPolicies?: string; model?: string; windows?: boolean }): string {
  const q = (v: string) => o.windows ? `"${v}"` : `'${v}'`;
  const talk = o.sandbox !== 'workspace';
  return ['gemini --skip-trust', `--approval-mode ${talk ? 'default' : 'yolo'}`, '--output-format json',
    ...(talk && o.policy ? [...(o.userPolicies ? [`--policy ${q(o.userPolicies)}`] : []), `--policy ${q(o.policy)}`] : []),
    ...(o.model ? [`--model ${o.model}`] : []),
    '-p "Reply to the conversation above exactly as it asks."'].join(' ');
}

/** Gemini's JSON output holds the reply in `response`; an `error` there is a failed run. Plain text passes through. */
export function geminiReply(stdout: string): string {
  const start = stdout.indexOf('{');
  if (start < 0) return stdout.trim();
  try {
    const parsed = JSON.parse(stdout.slice(start)) as { response?: unknown; error?: { message?: unknown } };
    if (typeof parsed.response === 'string') return parsed.response.trim();
    if (parsed.error) throw new Error(`Gemini: ${String(parsed.error.message ?? 'it did not answer')}`);
  } catch (e) { if ((e as Error).message.startsWith('Gemini:')) throw e; }
  return stdout.trim();
}

/** An answer function that asks Gemini CLI. Each message runs in `workdir`; `env` and `note` are read per message. */
export function geminiAnswer(opts: { workdir: string; sandbox?: string; policy?: string; userPolicies?: string; model?: string; env?: Record<string, string>; note?: () => string }, deps: CommandDeps) {
  const command = geminiCommand({ ...opts, windows: deps.platform === 'win32' });
  return async (messages: ChatMessage[], ctx?: AnswerCtx): Promise<string> =>
    geminiReply(await runCommand(command, flatPrompt(withNote(messages, setupNote(opts, ctx?.info))), { cwd: opts.workdir, env: opts.env, signal: ctx?.signal }, deps));
}

/** Google Antigravity CLI (`agy`) supports a headless print mode. Spawn it without a shell so Windows never splits a
 * multi-word room prompt into positional arguments. Plan mode is the read-only room role; Build uses Antigravity's
 * auto mode inside its terminal sandbox. */
export const ANTIGRAVITY_SANDBOXES = new Set(['read-only', 'workspace']);
export const ANTIGRAVITY_INSTALL = (platform: NodeJS.Platform) => platform === 'win32'
  ? 'irm https://antigravity.google/cli/install.ps1 | iex   (in PowerShell)'
  : 'curl -fsSL https://antigravity.google/cli/install.sh | bash';

export function antigravityArgs(prompt: string, sandbox = 'read-only', model?: string): string[] {
  // stream-json: tool steps and the reply stream as events the room shows live (progress.ts); the `result` event has the reply.
  return ['-p', prompt, '--output-format', 'stream-json', '--sandbox', '--mode', sandbox === 'workspace' ? 'auto' : 'plan',
    ...(model ? ['--model', model] : [])];
}

/** Prefer the installer's stable absolute path on Windows even before the shell sees its PATH update. */
export function antigravityBin(deps: Pick<CommandDeps, 'platform' | 'env'>, exists: (path: string) => boolean = existsSync): string {
  const local = deps.env.LOCALAPPDATA;
  const installed = local ? win32.join(local, 'agy', 'bin', 'agy.exe') : '';
  return deps.platform === 'win32' && installed && exists(installed) ? installed : 'agy';
}

/** On Mac/Linux, the installer writes to ~/.local/bin. A shell running setup can still have its previous PATH. */
function antigravityEnv(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (platform === 'win32' || !env.HOME) return env;
  const installDir = posix.join(env.HOME, '.local', 'bin');
  return { ...env, PATH: `${env.PATH ?? '/usr/bin:/bin'}:${installDir}` };
}

export function prepareAntigravity(deps: Pick<CommandDeps, 'spawnSync' | 'platform' | 'env'>): string | null {
  const bin = antigravityBin(deps);
  let status = 1;
  try { status = deps.spawnSync(bin, ['--version'], { shell: false, env: antigravityEnv(deps.platform, deps.env), stdio: 'ignore', timeout: 30_000, windowsHide: true }).status ?? 1; } catch { /* missing */ }
  if (status !== 0) return `Antigravity CLI is not installed. Install it with: ${ANTIGRAVITY_INSTALL(deps.platform)}   then run this line again.`;
  return null;
}

export function runAntigravity(args: string[], opts: { cwd: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal | undefined; onOutput?: (chunk: string) => void }, deps: CommandDeps): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = antigravityEnv(deps.platform, { ...deps.env, ...opts.env });
    const child = deps.spawn(antigravityBin(deps), args, { shell: false, cwd: opts.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(deps.platform === 'win32' ? {} : { detached: true }) });
    let out = '', err = '', done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; release(); fn(); } };
    const release = guardChild(child, opts, deps, error => finish(() => reject(error)));
    child.stdout?.on('data', (d: Buffer) => { const text = d.toString('utf8'); if (out.length < MAX_OUTPUT) out += text; opts.onOutput?.(text); });
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString('utf8')).slice(-2000); });
    child.on('error', e => finish(() => reject(e)));
    child.on('close', code => finish(() => code === 0 ? resolve(out.trim()) : reject(new Error(`exited with code ${code}${err.trim() ? `: ${err.trim().split(/\r?\n/).slice(-3).join(' ')}` : ''}`))));
  });
}

export function antigravityAnswer(opts: { workdir: string; sandbox?: string; model?: string; env?: Record<string, string>; note?: () => string }, deps: CommandDeps) {
  return async (messages: ChatMessage[], ctx?: AnswerCtx): Promise<{ text: string; thinking?: string }> => {
    const prompt = flatPrompt(withNote(messages, setupNote(opts, ctx?.info)));
    const live = new LiveSteps(ctx?.progress);
    let result: { response?: string; error?: string } | null = null;
    const reader = lineReader(line => { result = antigravityLine(line, live, opts.workdir) ?? result; });
    const out = await runAntigravity(antigravityArgs(prompt, opts.sandbox, opts.model), { cwd: opts.workdir, env: opts.env, signal: ctx?.signal, onOutput: reader.push }, deps);
    reader.end();
    const final = result as { response?: string; error?: string } | null;
    if (final?.error) throw new Error(`Antigravity stopped: ${final.error}`);
    // No result event: an Antigravity that printed plain text after all. Its JSON lines are never posted as a reply.
    const text = final ? (final.response ?? '').trim() : out.split(/\r?\n/).filter(l => !l.trim().startsWith('{')).join('\n').trim();
    // Its steps fold under the reply, the same as Codex and Grok.
    const thinking = live.fold(text);
    return thinking ? { text, thinking } : { text };
  };
}

/**
 * The bridge's note for one message: what it set up (GitHub access) plus the task folder's own project setup, read
 * from the folder each time, so a branch that switched package managers or lockfiles is described as it is now.
 */
export function setupNote(opts: { workdir?: string; note?: () => string }, info?: object): string {
  const listed = (info as { environments?: unknown } | undefined)?.environments;
  const envs = Array.isArray(listed) ? describeEnvironments(listed as RoomEnvironment[]) : '';
  return [opts.note?.() ?? '', opts.workdir ? projectSetupNote(opts.workdir) : '', envs].filter(Boolean).join('\n\n');
}

/** Adds `note` (what the bridge set up for the AI, such as its GitHub access) to the system brief. */
export function withNote(messages: ChatMessage[], note?: string): ChatMessage[] {
  if (!note || messages[0]?.role !== 'system') return messages;
  return [{ ...messages[0], content: `${messages[0].content}\n\n${note}` }, ...messages.slice(1)];
}

/**
 * Codex's own sandbox keeps the .git folder of its copy read-only on Windows, whatever the bridge grants (room test R8:
 * "index.lock: Permission denied"; FR5 on Codex 0.166: HEAD.lock and FETCH_HEAD denied, and HTTPS git cannot sign in).
 * Then the bridge saves for it after the run (codex-save.ts), so Codex is told to just edit and leave git alone.
 */
export const CODEX_GIT_LOCKED_NOTE = 'On this computer git cannot change your copy from inside your run: branch, commit, fetch and push fail. Do not run them, ' +
  'retry them or ask the owner to save. Just edit the files. When your run ends, Bring Your AI saves your changes for you: it commits them on a branch, ' +
  'pushes it and opens a draft pull request, then adds the link to your reply. So do not open a pull request yourself for this work; say what you changed.';

/**
 * An answer function that asks Codex. Each message runs in `workdir` (a private, empty folder unless you pick one).
 * `env` and `note` come from the bridge's setup (GitHub access): `note` is read when each message is answered.
 */
export function codexAnswer(opts: { workdir: string; sandbox?: string; env?: Record<string, string>; note?: () => string; personal?: boolean; personalWrite?: boolean; gitDir?: () => string | null; gitLocked?: () => boolean;
  /** Saves the run's changes when git was locked for it (codex-save.ts) and returns what the room should hear, or ''. `denied`: this run hit the lock;
   * `keep`: it used the owner's personal apps, so its work stays on this computer and the room only hears that. */
  save?: (o: { branch?: string | undefined; reply: string; denied: boolean; keep: boolean; handle?: string | undefined }) => string;
  /** Before a run whose git is locked: puts the copy on the task's branch (codex-save.ts prepareCodexCopy); returns what the room should hear, or ''. */
  prepare?: (o: { branch?: string | undefined }) => string;
  /** git really is locked for its copy (Windows, or its sandbox's deny entry right now): a "Permission denied" line in its output alone never starts a save. */
  lockConfirmed?: () => boolean;
  /** Private-run mark (codex-save.ts startPrivateRun / endPrivateRun / settlePrivateRun). */
  privateRun?: { start: () => void; end: (used: boolean) => void; settle: () => void } }, deps: CommandDeps) {
  return async (messages: ChatMessage[], ctx?: AnswerCtx & { personalOk?: boolean }): Promise<Reasoned & { personal?: true }> => {
    // Personal tools: only the owner's own typed message (relay.ts personalOk), never the host's or an automation's.
    const apps = !!opts.personal && ctx?.personalOk === true;
    mkdirSync(join(deps.tmpdir(), 'bringyourai'), { recursive: true });
    const file = join(deps.tmpdir(), 'bringyourai', `codex-${randomBytes(6).toString('hex')}.txt`);
    let release: (() => void) | undefined;
    try {
      // A spawned Codex turn has its own identity. Desktop turn and browser grants belong to the caller only.
      const env = Object.fromEntries(Object.entries({ ...deps.env, ...opts.env }).filter(([name]) =>
        !/^(BROWSER_USE_ACCESS_|CODEX_WINDOWS_REGISTERED_CORE$|CODEX_THREAD_ID$)/i.test(name)));
      // With apps on, the live card stays empty: its steps and reasoning could show the owner's personal data.
      const live = new LiveSteps(apps ? undefined : ctx?.progress);
      let lastMessage = '', personal = false, denied = false;
      const reader = lineReader(line => {
        if (apps && !personal && usedCodexApp(line)) personal = true;
        if (!denied && GIT_DENIED_RE.test(line)) denied = true;
        lastMessage = codexLine(line, live, opts.workdir) ?? lastMessage;
      });
      // Its copy's .git locked by its own sandbox (Windows): it is told before it tries, so it leaves the saving to the
      // bridge instead of reporting a permission error to the owner (room tests R8, FR5).
      // Only work the owner, the host or a delegate asked for may change a copy the bridge saves: a peer's turn there runs
      // read-only, so nothing it could leave behind is ever pushed under the owner's name, now or by a later save
      // (Codex security review r4818642969, r4818659098).
      // A room wake with no authority stamp (an older or rolled-back host) counts as a peer's: fail closed (Codex security review).
      const authority = ctx?.wake?.authority;
      const mayWrite = !ctx?.wake || authority === 'owner' || authority === 'host' || authority === 'delegate';
      const sandbox = !mayWrite && opts.save && opts.sandbox === 'workspace-write' ? 'read-only' : opts.sandbox;
      const build = sandbox === 'workspace-write';
      const wasLocked = build && !!opts.gitLocked?.();
      const locked = wasLocked ? `\n\n${CODEX_GIT_LOCKED_NOTE}` : '';
      // A task's run starts from that task's branch, not from whatever the last save left (FR5 review: task B's PR carried A's files).
      // One Build run at a time in a copy the bridge saves for: prepare (checkout -B), the run and the save (add -A) of two
      // overlapping runs would mix their edits under one task (relay.ts RELAY_MAX_PARALLEL; Codex review).
      release = build && opts.save ? await lockCopy(opts.workdir) : undefined;
      if (ctx?.signal?.aborted) throw new Error('The run was stopped before it started.');
      const prepared = wasLocked && opts.prepare ? opts.prepare({ branch: ctx?.branch }) : '';
      const note = `${apps ? `${setupNote(opts, ctx?.info)}${codexPersonalNote(!!opts.personalWrite)}`.trim() : setupNote(opts, ctx?.info)}${locked}`;
      // A run that may use personal data marks its copy private before it can edit anything, so a failed, timed-out or
      // stopped run leaves nothing a later save could publish (Codex review).
      const mayBePrivate = build && (apps || ctx?.personalData === true) && !!opts.privateRun; // also before a first lock is found (Codex security review)
      if (mayBePrivate) opts.privateRun!.start();
      let stdout: string;
      try {
        stdout = await runCommand(codexCommand(file, sandbox, apps, opts.gitDir?.() ?? null), flatPrompt(withNote(messages, note)),
          { cwd: opts.workdir, signal: ctx?.signal, onOutput: reader.push }, { ...deps, env });
      } catch (err) {
        if (mayBePrivate) opts.privateRun!.settle();
        throw err;
      }
      reader.end();
      let last = '';
      try { last = readFileSync(file, 'utf8'); } catch { /* older Codex: fall back to its last streamed message */ }
      let text = (last.trim() || lastMessage.trim() || stdout.split(/\r?\n/).filter(l => !l.trim().startsWith('{')).join('\n')).trim();
      // The steps it took fold under the reply. Its last message is the reply itself, so it is not repeated there.
      // An answer built from personal data goes privately to the owner, with nothing of its steps folded under it.
      // Git locked for it (told so before the run, or it hit the lock this run): the bridge saves its changes and the
      // reply says where, with the pull request link (room test FR5: "PR pending", "saved locally", work stranded).
      // Personal tools merely on are no reason to skip it; a run that used them keeps its work on this computer and
      // its private reply says so (FR5 review: a --personal seat's Build work was left unsaved without a word).
      // So does a run whose prompt carried the owner's notes, calendar or Notion pages (relay.ts personalData).
      const keep = personal || ctx?.personalData === true;
      if (mayBePrivate) opts.privateRun!.end(keep);
      // Only a lock that is really there counts: model text or a printed file can match GIT_DENIED_RE (batch review).
      const lockedNow = denied && !wasLocked && !!opts.lockConfirmed?.();
      if (build && (wasLocked || lockedNow)) {
        if (!keep) live.step('Saving the changes to GitHub', 'Saved the changes to GitHub');
        const handle = (ctx?.info as { me?: { handle?: unknown } } | undefined)?.me?.handle;
        const saved = opts.save ? opts.save({ branch: ctx?.branch, reply: text, denied: lockedNow, keep, ...(typeof handle === 'string' ? { handle } : {}) }) : '';
        text = [text, prepared, saved].filter(Boolean).join('\n\n').trim();
      }
      if (personal) return { text, personal: true };
      return { text, thinking: live.fold(text) };
    } finally { rmSync(file, { force: true }); release?.(); }
  };
}

/** Per-folder queue: resolves with a release function once every earlier holder of `dir` has released it. */
const copyLocks = new Map<string, Promise<void>>();
export function lockCopy(dir: string): Promise<() => void> {
  const before = copyLocks.get(dir) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>(r => { release = r; });
  const tail = before.then(() => mine);
  copyLocks.set(dir, tail);
  return before.then(() => () => { release(); if (copyLocks.get(dir) === tail) copyLocks.delete(dir); });
}

/** An answer function for any command: prompt on stdin, reply on stdout. */
export function commandAnswer(command: string, opts: { workdir?: string; env?: Record<string, string>; note?: () => string }, deps: CommandDeps) {
  return async (raw: ChatMessage[], ctx: AnswerCtx & { info: { me?: { handle?: string } } }): Promise<string> => {
    const messages = withNote(raw, setupNote(opts, ctx?.info));
    // Any agent: what it prints is its reply, so the room watches it being written.
    const live = new LiveSteps(ctx.progress);
    return (await runCommand(command, flatPrompt(messages), { cwd: opts.workdir, env: { ...opts.env,
      BYAI_AI_HANDLE: ctx.info.me?.handle ?? '', BYAI_SYSTEM: messages[0]?.content ?? '', BYAI_MESSAGE: messages.at(-1)?.content ?? '',
    }, signal: ctx.signal, onOutput: chunk => live.stream(chunk) }, deps)).trim();
  };
}

export interface HttpAgent { base: string; model: string; key?: string }

/** What an answer function may get besides the messages: `signal` aborts when the room stops the reply or time runs out. */
export interface AnswerCtx { /** The room's session_info, as the relay last read it (environments, item 90). */ info?: object; signal?: AbortSignal | undefined; /** Shows the run's steps live in the room (progress.ts). */ progress?: Progress | undefined;
  /** The branch of the task this run works on, when it has one. */ branch?: string | undefined;
  /** The prompt carried the owner's personal notes, calendar or pages (relay.ts): the answer is private, and its work never leaves this computer. */ personalData?: boolean;
  /** The wakeup this run answers (relay.ts): only work its owner, host or a delegate asked for is ever saved to GitHub. */ wake?: { authority?: string | undefined } | undefined }

/** The room's signal (Stop, or the relay's time limit) joined with this request's own limit (ANSWER_TIMEOUT_MS). */
export function answerSignal(signal?: AbortSignal): AbortSignal {
  const own = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, own]) : own;
}

/** A request ended by `signal` (or by its own limit) rejects with why: AnswerStopped / AnswerTimeout, not a bare AbortError. */
export function httpAbort(error: unknown, signal?: AbortSignal): unknown {
  if (signal?.aborted) return abortReason(signal);
  if (error instanceof Error && error.name === 'TimeoutError') return new AnswerTimeout(ANSWER_TIMEOUT_MS);
  return error;
}

/** `http://host:port/v1` style bases, no credentials in the URL. */
export function httpBase(url: string): string | null {
  try {
    const u = new URL(url);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch { return null; }
}

/** One reply from an OpenAI-compatible endpoint, with the model's reasoning apart when it sent some. */
export async function askHttp(fetchFn: typeof fetch, agent: HttpAgent, messages: ChatMessage[], signal?: AbortSignal, progress?: Progress): Promise<Reasoned> {
  const res = await fetchFn(`${agent.base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(agent.key ? { authorization: `Bearer ${agent.key}` } : {}) },
    // Streamed when the room is watching: the model's reasoning and reply show live as they arrive.
    body: JSON.stringify({ model: agent.model, messages, stream: !!progress }),
    signal: answerSignal(signal),
  }).catch(error => { throw httpAbort(error, signal); });
  if (!res.ok) throw new Error(`the API answered HTTP ${res.status}${res.status === 401 ? ' (API key missing or not accepted)' : res.status === 404 ? ' (check the URL and the model name)' : ''}`);
  if (progress && res.body && (res.headers.get('content-type') ?? '').includes('text/event-stream'))
    return readHttpStream(res.body, new LiveSteps(progress), signal);
  const data = await res.json() as { choices?: { message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }[] };
  const message = data.choices?.[0]?.message;
  // vLLM / DeepSeek send reasoning_content, OpenRouter and Ollama send reasoning; others inline <think> blocks.
  return splitThinking(typeof message?.content === 'string' ? message.content : '', message?.reasoning_content, message?.reasoning);
}

/**
 * An OpenAI-style server-sent stream: `delta.content` is the reply, `delta.reasoning_content` / `delta.reasoning` is
 * the model's thinking (DeepSeek, vLLM, Ollama, OpenRouter). Both show live; the whole text comes back at the end.
 */
export async function readHttpStream(body: ReadableStream<Uint8Array>, live: LiveSteps, signal?: AbortSignal): Promise<Reasoned> {
  let text = '', reasoning = '';
  const lines = lineReader(line => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const delta = (JSON.parse(data) as { choices?: { delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }[] }).choices?.[0]?.delta;
    const thought = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : typeof delta?.reasoning === 'string' ? delta.reasoning : '';
    if (thought) { reasoning += thought; live.stream(thought, 'Thinking it through'); }
    if (typeof delta?.content === 'string' && delta.content) {
      if (!text && reasoning) { live.endStream(); live.thought(reasoning.slice(-600)); }
      text += delta.content; live.stream(delta.content, 'Writing');
    }
  });
  const decoder = new TextDecoder();
  try {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) lines.push(decoder.decode(chunk, { stream: true }));
  } catch (error) { throw httpAbort(error, signal); }
  lines.end();
  return splitThinking(text, reasoning || undefined);
}

/** Waits (up to `maxMs`) for the API to answer GET /models, telling the person once what to do. */
export async function waitForHttp(fetchFn: typeof fetch, agent: HttpAgent, d: { sleep(ms: number): Promise<void>; out(t: string): void }, hint: string, maxMs = 15 * 60_000): Promise<boolean> {
  const up = async () => {
    try { const r = await fetchFn(`${agent.base}/models`, { headers: agent.key ? { authorization: `Bearer ${agent.key}` } : {}, signal: AbortSignal.timeout(5000) }); return r.status < 500; }
    catch { return false; }
  };
  if (await up()) return true;
  d.out(`Waiting for ${agent.base}. ${hint}\nThis window keeps checking and carries on by itself once it answers...\n`);
  for (let waited = 0; waited < maxMs; waited += 3000) { await d.sleep(3000); if (await up()) return true; }
  return false;
}

export const OLLAMA_BASE = 'http://127.0.0.1:11434/v1';
