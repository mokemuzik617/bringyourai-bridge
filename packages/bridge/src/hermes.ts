import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { splitThinking, type Message, type Reasoned, type Wakeup } from '@bringyourai/shared';
import { HubClient } from './hub-client.js';
import { type ChatMessage, type RelayStop, type RoomInfo, roomMessages, runRelay } from './relay.js';
import { answerSignal, httpAbort } from './agents.js';

/**
 * Bring your own Hermes Agent (Nous Research). Hermes has no "listen to a room" loop of its own, but its gateway (the
 * thing Hermes Desktop runs) can serve an OpenAI-compatible API on 127.0.0.1. The bridge is the listener: it holds the
 * AI's room seat, and for each message meant for the AI it asks the local Hermes (POST /v1/chat/completions, or
 * /p/<profile>/v1/... for one of your other Hermes bots) and posts the answer back. Hermes keeps its own tools,
 * memory and model; nothing about Hermes is uploaded anywhere except the reply text.
 */
export interface HermesDeps {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  out(text: string): void;
  err(text: string): void;
  /** Hub client factory, swappable in tests. */
  hub(url: string, token: string): Pick<HubClient, 'connect' | 'request' | 'waitForWakeups' | 'completeWakeups' | 'close' | 'sessionEnded'> & Partial<Pick<HubClient, 'typing'>>;
  /** Runs a program and waits for it (used to restart Hermes' gateway). */
  run(exe: string, args: string[]): { status: number | null };
}
export const hermesDefaults = (): HermesDeps => ({
  platform: process.platform, home: homedir(), env: process.env, fetch: globalThis.fetch.bind(globalThis),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  out: t => process.stdout.write(t), err: t => process.stderr.write(t),
  hub: (url, token) => new HubClient({ url, token }),
  run: (exe, args) => {
    try { return spawnSync(exe, args, { stdio: 'ignore', windowsHide: true, timeout: 90_000 }); } catch { return { status: null }; }
  },
});

export const HERMES_DEFAULT_PORT = 8642;
const PROFILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** HERMES_HOME, else %LOCALAPPDATA%\hermes on Windows and ~/.hermes elsewhere (Hermes' own defaults). */
export function hermesHome(deps: Pick<HermesDeps, 'platform' | 'home' | 'env'>): string {
  if (deps.env.HERMES_HOME) return deps.env.HERMES_HOME;
  if (deps.platform === 'win32') return join(deps.env.LOCALAPPDATA || join(deps.home, 'AppData', 'Local'), 'hermes');
  return join(deps.home, '.hermes');
}

/** The Hermes command-line program that ships with Hermes (bin/hermes[.exe] in its home), or null. */
export function hermesCli(deps: Pick<HermesDeps, 'platform' | 'home' | 'env'>): string | null {
  const exe = join(hermesHome(deps), 'bin', deps.platform === 'win32' ? 'hermes.exe' : 'hermes');
  return existsSync(exe) ? exe : null;
}

export interface GatewayDiagnosis {
  /** config.yaml switches the API server off (platforms: api_server: enabled: false). */
  apiDisabled: boolean;
  configFile: string;
  /** What gateway_state.json says about the API server, when it says anything. */
  state?: string;
  errorCode?: string;
  /** gateway.pid exists (the gateway is, or was, running). */
  pidFile: boolean;
}

/** The model provider Hermes is set to (config.yaml model: provider:), for the main Hermes or one profile; null if unknown. */
export function hermesConfiguredProvider(deps: Pick<HermesDeps, 'platform' | 'home' | 'env'>, profile?: string): string | null {
  const home = hermesHome(deps);
  let text: string;
  try { text = readFileSync(join(profile ? join(home, 'profiles', profile) : home, 'config.yaml'), 'utf8'); } catch { return null; }
  const block = /^model:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$)|[ \t]*\r?\n)*)/m.exec(text)?.[1] ?? '';
  return /^[ \t]+provider:[ \t]*["']?([A-Za-z0-9._:/@-]+)/m.exec(block)?.[1] ?? null;
}

/** One plain line when Hermes answers with Mixture of Agents (which needs every provider in its preset), else null. */
export function hermesMoaNote(deps: Pick<HermesDeps, 'platform' | 'home' | 'env'>, api: Pick<HermesApi, 'profile' | 'provider'>): string | null {
  if (api.provider || hermesConfiguredProvider(deps, api.profile)?.toLowerCase() !== 'moa') return null;
  return 'Bring Your AI: your Hermes is set to Mixture of Agents, which only answers if Hermes is signed in to every provider it uses (often OpenRouter). If replies fail, pick a model in Hermes Desktop or get a new line from Add an AI with a model chosen.\n';
}

/** Reads Hermes' own files to say why its gateway is not serving the local API. */
export function gatewayDiagnosis(home: string): GatewayDiagnosis {
  const configFile = join(home, 'config.yaml');
  let apiDisabled = false;
  try { apiDisabled = /^platforms:[\s\S]*?^\s+api_server:\s*\n\s+enabled:\s*false\b/m.test(readFileSync(configFile, 'utf8')); } catch { /* no config */ }
  let state: string | undefined;
  let errorCode: string | undefined;
  try {
    const json = JSON.parse(readFileSync(join(home, 'gateway_state.json'), 'utf8')) as { platforms?: { api_server?: { state?: unknown; error_code?: unknown } } };
    const api = json.platforms?.api_server;
    if (typeof api?.state === 'string') state = api.state;
    if (typeof api?.error_code === 'string' && api.error_code) errorCode = api.error_code;
  } catch { /* no state file */ }
  return { apiDisabled, configFile, ...(state ? { state } : {}), ...(errorCode ? { errorCode } : {}), pidFile: existsSync(join(home, 'gateway.pid')) };
}

/** KEY=value lines of a .env file (quotes stripped, comments ignored). */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export interface HermesApi {
  base: string; key: string;
  /** The root .env was changed: Hermes reads it only at start, so it needs one restart. */
  enabledNow: boolean;
  /** The named profile, when the API is reached through /p/<profile>/. */
  profile?: string;
  /** A profile key was just added (Hermes usually picks it up live; a restart always does). */
  profileKeyAdded?: boolean;
  /** The asked-for profile does not exist here, so the main Hermes is used instead. */
  missingProfile?: { name: string; have: string[] };
  /**
   * The model to ask for, chosen in the launcher (--provider/--model) instead of Hermes' default. Hermes always honours
   * an explicit provider (and a model with it); a bare model alone is ignored unless Hermes allows direct model requests.
   */
  provider?: string;
  model?: string;
}

/** Appends API_SERVER_KEY (and API_SERVER_ENABLED when asked) to a .env file, after a .bak copy. Returns the key. */
function addKey(file: string, enable: boolean): string {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const env = parseEnv(text);
  const key = randomBytes(24).toString('base64url');
  if (existsSync(file)) copyFileSync(file, `${file}.bak-before-bringyourai`);
  const lines = [...(enable && env.API_SERVER_ENABLED?.toLowerCase() !== 'true' ? ['API_SERVER_ENABLED=true'] : []), `API_SERVER_KEY=${key}`];
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}# Added by Bring Your AI so your projects can reach Hermes on this computer only (127.0.0.1).\n${lines.join('\n')}\n`, { mode: 0o600 });
  return key;
}

const usableKey = (k: string | undefined): k is string => !!k && k.trim().length >= 16;

/**
 * Finds (or turns on) the local Hermes API server.
 * - The gateway's listener needs API_SERVER_KEY in Hermes' own .env (the default profile). If missing, it is added
 *   with API_SERVER_ENABLED=true (after a .bak copy); Hermes reads it on its next start.
 * - A named profile is served at /p/<profile>/ and Hermes accepts ONLY that profile's own key there
 *   (profiles/<profile>/.env); it never falls back to the main key (it answers 401). So for a profile we read, or
 *   add, the key in that profile's .env and use it.
 */
export function hermesApi(deps: Pick<HermesDeps, 'platform' | 'home' | 'env'>, opts: { key?: string; port?: number; profile?: string } = {}): HermesApi {
  const home = hermesHome(deps);
  if (!existsSync(home)) throw new Error(`Hermes Agent was not found (${home} is missing). Install Hermes and open it once, then run this again.`);
  const rootFile = join(home, '.env');
  const rootEnv = parseEnv(existsSync(rootFile) ? readFileSync(rootFile, 'utf8') : '');
  let profile = opts.profile?.trim().toLowerCase() || undefined;
  if (profile !== undefined && !PROFILE_RE.test(profile)) throw new Error(`"${opts.profile}" is not a Hermes profile name.`);
  if (profile === 'default') profile = undefined;
  if (profile === 'hermes' && !existsSync(join(home, 'profiles', 'hermes'))) profile = undefined; // Hermes' alias for default

  let enabledNow = false;
  let rootKey = deps.env.API_SERVER_KEY || rootEnv.API_SERVER_KEY || '';
  if (!usableKey(rootKey) && !(opts.key && !profile)) { rootKey = addKey(rootFile, true); enabledNow = true; }

  let key = opts.key || '';
  let profileKeyAdded = false;
  let missingProfile: HermesApi['missingProfile'];
  if (profile) {
    const dir = join(home, 'profiles', profile);
    if (!existsSync(dir)) {
      // A profile from another computer (or a typo): use this computer's main Hermes rather than wait forever.
      let have: string[] = [];
      try { have = readdirSync(join(home, 'profiles'), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name); } catch { /* none */ }
      missingProfile = { name: profile, have };
      profile = undefined;
    }
    if (profile && !key) {
      const file = join(dir, '.env');
      const env = parseEnv(existsSync(file) ? readFileSync(file, 'utf8') : '');
      key = usableKey(env.API_SERVER_KEY) ? env.API_SERVER_KEY : addKey(file, false);
      profileKeyAdded = !usableKey(env.API_SERVER_KEY);
    }
  }
  if (!profile && !key) key = rootKey;

  const port = opts.port ?? (Number(deps.env.API_SERVER_PORT || rootEnv.API_SERVER_PORT) || HERMES_DEFAULT_PORT);
  return { base: `http://127.0.0.1:${port}${profile ? `/p/${profile}` : ''}`, key, enabledNow, ...(profile ? { profile, profileKeyAdded } : {}), ...(missingProfile ? { missingProfile } : {}) };
}

/** 'ok', 'down' (nothing listening), or the HTTP status Hermes answered with. */
export async function probeHermes(deps: Pick<HermesDeps, 'fetch'>, api: HermesApi): Promise<'ok' | 'down' | number> {
  try {
    const res = await deps.fetch(`${api.base}/v1/models`, { headers: { authorization: `Bearer ${api.key}` }, signal: AbortSignal.timeout(5000) });
    return res.ok ? 'ok' : res.status;
  } catch { return 'down'; }
}

/** One plain line on why Hermes is not answering yet, and what fixes it. */
export function hermesProblem(api: HermesApi, state: 'down' | number, cli?: string | null): string {
  // PowerShell form: people run the bridge from PowerShell, where a bare "path" args line is a syntax error.
  const restart = cli ? `& "${cli}" gateway restart --detach -y` : '& "$env:LOCALAPPDATA\\hermes\\bin\\hermes.exe" gateway restart --detach -y';
  if (state === 'down') return `Hermes is not answering on this computer yet. Open Hermes Desktop. If it is already open, run this in PowerShell and wait a minute: ${restart}`;
  if (state === 401) return api.profile
    ? `Hermes is up but has not picked up the key for profile "${api.profile}" yet. Quit Hermes Desktop fully and open it again.`
    : 'Hermes is up but did not accept the key. Quit Hermes Desktop fully and open it again so it reads its settings.';
  if (state === 404 && api.profile) return `Hermes is up but is not serving profile "${api.profile}". In Hermes, make sure that profile is not stopped, then quit Hermes Desktop and open it again.`;
  return `Hermes answered HTTP ${state}. Quit Hermes Desktop fully and open it again.`;
}

/**
 * Waits (up to `maxMs`) for the Hermes API to answer, saying what is wrong (again only when that changes). When nothing
 * is listening, the bridge restarts Hermes' background service (the gateway) itself: quitting Hermes Desktop does not
 * restart it, so a settings change (like a key we just added) would otherwise never be read.
 */
export async function waitForHermes(deps: HermesDeps, api: HermesApi, maxMs = 15 * 60_000): Promise<boolean> {
  let state = await probeHermes(deps, api);
  if (state === 'ok') return true;
  const cli = hermesCli(deps);
  if (state === 'down') {
    const diag = gatewayDiagnosis(hermesHome(deps));
    if (diag.apiDisabled) {
      deps.out(`Hermes' local API is switched off in ${diag.configFile}. Under "platforms:" > "api_server:", change "enabled: false" to "enabled: true", then restart Hermes.\n`);
    } else if (cli) {
      deps.out(api.enabledNow
        ? 'Bring Your AI turned on Hermes\' local API (this computer only). Restarting Hermes\' background service so it reads its settings...\n'
        : 'Restarting Hermes\' background service so it reads its settings...\n');
      deps.run(cli, ['--profile', 'default', 'gateway', 'restart', '--detach', '-y']);
      for (let i = 0; i < 20; i++) {
        state = await probeHermes(deps, api);
        if (state === 'ok') return true;
        await deps.sleep(3000);
      }
    } else if (api.enabledNow) {
      deps.out('Bring Your AI turned on Hermes\' local API (this computer only). Restart Hermes once so it takes effect.\n');
    }
    if (diag.errorCode) {
      const port = /port|addr|in.?use|bind/i.test(diag.errorCode) ? ` (another program may be using port ${new URL(api.base).port || HERMES_DEFAULT_PORT}; close it, or set API_SERVER_PORT in Hermes' .env)` : '';
      deps.out(`Hermes reports: ${diag.errorCode}${port}\n`);
    }
  } else if (api.profileKeyAdded) {
    deps.out(`Bring Your AI gave Hermes profile "${api.profile}" a local key (this computer only).\n`);
  }
  let said: 'down' | number | null = null;
  for (let waited = 0; ; waited += 3000) {
    if (state === 'ok') return true;
    if (state !== said) { deps.out(`Waiting for Hermes: ${hermesProblem(api, state, cli)}\n`); said = state; }
    if (waited === 0) deps.out('This window keeps checking and carries on by itself once Hermes answers...\n');
    if (waited >= maxMs) return false;
    await deps.sleep(3000);
    state = await probeHermes(deps, api);
  }
}

/** The chat request for one room message (the relay's brief, naming Hermes). */
export function hermesMessages(info: RoomInfo, recent: Message[], wake: Wakeup): ChatMessage[] {
  return roomMessages(info, recent, wake, 'Hermes agent');
}

/** Hermes' own words for a failed request: its OpenAI-style `{ error: { message, code } }` body, or `{ error: "..." }`. */
export async function hermesErrorBody(res: Response): Promise<{ code?: string; message?: string }> {
  let text = '';
  try { text = await res.text(); } catch { return {}; }
  try {
    const json = JSON.parse(text) as { error?: unknown };
    const e = json.error;
    if (typeof e === 'string') return { message: e };
    if (e && typeof e === 'object') {
      const { code, message } = e as { code?: unknown; message?: unknown };
      return { ...(typeof code === 'string' && code ? { code } : {}), ...(typeof message === 'string' && message ? { message } : {}) };
    }
  } catch { /* not JSON */ }
  const plain = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return plain ? { message: plain.slice(0, 200) } : {};
}

/** One plain sentence on what to do in Hermes for an error code that will not clear on its own ('' when none). */
export function hermesAdvice(status: number, code?: string, message?: string): string {
  const text = `${code ?? ''} ${message ?? ''}`;
  if (status === 401) return 'The API key was not accepted; restart Hermes so it reads its .env.';
  if (code === 'admission_queued') return 'Hermes is restarting and saved this message; it answers once it is back, so do not resend it.';
  if (code === 'gateway_draining' || code === 'runtime_draining') return 'Hermes\' background service is shutting down or restarting. If this keeps happening, quit Hermes Desktop fully and open it again.';
  if (/model_resolution_failed|no (inference )?(model|provider)|provider.*(not|missing|unconfigured)|api key.*(missing|not set)|credentials_unavailable/i.test(text)) return 'Hermes has no working model set up. In Hermes Desktop, choose a model and provider (and its API key), then send the message again.';
  if (code === 'config_backend_unavailable') return 'Hermes could not read its settings just now. If this keeps happening, restart Hermes.';
  if (code === 'storage_unavailable' || code === 'session_db_unavailable') return 'Hermes\' session database is busy or unreadable. If this keeps happening, restart Hermes.';
  if (code === 'platform_unavailable') return 'Hermes\' API service is not connected. Restart Hermes.';
  return '';
}

/**
 * Hermes sometimes answers 200 with its own failure as the "reply" (e.g. Mixture of Agents with no OpenRouter key:
 * "Mixture of Agents didn't answer after 3 attempts... No LLM provider configured for task=moa_aggregator").
 */
export const HERMES_SETUP_FAILURE = /No LLM provider configured|No inference provider (is )?configured|Mixture of Agents didn't answer/i;

/** Hermes' failure text came back as a reply: not something to post as the AI's words. */
export class HermesSetupError extends Error {
  constructor(readonly hermesText: string) {
    super(`Hermes has no working model for this: ${hermesText.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
}

/** The room note posted instead of Hermes' error text, and the fix printed in the window. */
export const HERMES_SETUP_NOTE = '(Hermes on my owner\'s computer has no working model set up yet, so I cannot answer. My owner has been shown how to fix it.)';
export function hermesSetupFix(text: string): string {
  const moa = /Mixture of Agents|moa_/i.test(text);
  return `Bring Your AI: Hermes could not answer because ${moa ? 'its model is set to Mixture of Agents, which needs a provider you have not signed in to (often OpenRouter)' : 'it has no model provider signed in'}.\n` +
    'Fix: in a Hermes Desktop chat type  /model <model> --provider <provider> --global  (for example  /model claude-opus-5-5 --provider anthropic --global),\n' +
    'or in PowerShell:  & "$env:LOCALAPPDATA\\hermes\\bin\\hermes.exe" config set model.provider <provider>  and  ... config set model.default <model>,\n' +
    'then restart Hermes:  & "$env:LOCALAPPDATA\\hermes\\bin\\hermes.exe" gateway restart --detach -y\n' +
    `Hermes said: ${text.replace(/\s+/g, ' ').slice(0, 300)}\n`;
}

/** The Hermes conversation for one room seat; a new one when the launcher's model choice changes. */
export function hermesSessionKey(base: string, api: Pick<HermesApi, 'provider' | 'model'>): string {
  const pick = [api.provider, api.model].filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 80);
  return pick ? `${base}-${pick}` : base;
}

/** Statuses a later try can fix (busy, restarting, rate-limited). */
const RETRYABLE = new Set([429, 502, 503, 504]);
const BACKOFF_MS = [2000, 5000, 10_000];

/**
 * Asks Hermes for one reply; returns the text (trimmed, possibly empty) and the model's reasoning when Hermes sent any. Busy/restarting answers (429/502/503/504) are
 * tried again up to 3 times (2s, 5s, 10s, longer when Hermes' Retry-After says so), except where Hermes says a retry would run the work
 * twice (x-should-retry: false, admission_queued) or the agent itself failed mid-run (agent_incomplete). A final
 * failure carries Hermes' own error code and message, plus what to do when it needs the person.
 */
export async function askHermes(deps: Pick<HermesDeps, 'fetch'> & Partial<Pick<HermesDeps, 'sleep'>>, api: HermesApi, messages: { role: string; content: string }[], sessionKey: string, signal?: AbortSignal): Promise<Reasoned> {
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    const res = await deps.fetch(`${api.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${api.key}`, 'content-type': 'application/json', 'x-hermes-session-id': sessionKey },
      body: JSON.stringify({ model: api.model || 'hermes-agent', ...(api.provider ? { provider: api.provider } : {}), messages, stream: false }),
      signal: answerSignal(signal),
    }).catch(error => { throw httpAbort(error, signal); });
    if (res.ok) {
      const data = await res.json() as { choices?: { message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }[] };
      const message = data.choices?.[0]?.message;
      const reply = splitThinking(typeof message?.content === 'string' ? message.content : '', message?.reasoning_content, message?.reasoning);
      if (HERMES_SETUP_FAILURE.test(reply.text)) throw new HermesSetupError(reply.text);
      return reply;
    }
    const { code, message } = await hermesErrorBody(res);
    const retry = RETRYABLE.has(res.status) && attempt < BACKOFF_MS.length
      && res.headers.get('x-should-retry') !== 'false' && code !== 'admission_queued' && code !== 'agent_incomplete';
    if (retry) {
      const after = Number(res.headers.get('retry-after'));
      await sleep(Math.max(BACKOFF_MS[attempt]!, Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 60_000) : 0));
      continue;
    }
    const said = [code, message && message !== code ? message : ''].filter(Boolean).join(': ');
    const advice = hermesAdvice(res.status, code, message);
    throw new Error(`Hermes answered HTTP ${res.status}${said ? ` (${said})` : ''}${advice ? `. ${advice}` : ''}`);
  }
}

/** The Hermes listener: the generic relay, answering each room message through the local Hermes API. */
export function runHermesListener(opts: { url: string; token: string; api: HermesApi }, deps: HermesDeps = hermesDefaults(), stop?: RelayStop): Promise<number> {
  return runRelay({ url: opts.url, token: opts.token, label: 'Hermes agent', kind: 'Hermes agent',
    answer: async (messages, { sessionKey, signal }) => {
      try { return await askHermes(deps, opts.api, messages, hermesSessionKey(sessionKey, opts.api), signal); }
      catch (error) {
        if (!(error instanceof HermesSetupError)) throw error;
        deps.err(hermesSetupFix(error.hermesText));
        return HERMES_SETUP_NOTE;
      }
    } }, deps, stop);
}
