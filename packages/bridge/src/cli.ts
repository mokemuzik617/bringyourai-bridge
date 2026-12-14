#!/usr/bin/env node
import { personalPath } from './personal.js';
import { describeEnvironments, eventsCompatible, protocolCompatible, type RoomEnvironment } from '@bringyourai/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HubClient, ROOM_KEY_REJECTED_EXIT } from './hub-client.js';
import { type CheckIn, bridgeInstructions } from './instructions.js';
import { registerListenPrompt, registerTools } from './tools.js';
import { CONNECT_USAGE, IDLE_HOLD_MAX_MS, runConnect, runListen, runSetup } from './listener.js';
import { freshen } from './update.js';
import { activityPath } from './activity.js';
import { steerPath } from './steer.js';
import { mergeOkPath } from './git-guard.js';
import { homedir } from 'node:os';
import { ACCOUNT_TOKEN_PREFIX, runAccountConnect, runRooms } from './account.js';
import { runAutostart, runRunner, runStart, runStatus, runStop } from './background.js';
import { safeProjectFolder, setFolderRoomPath } from './workspace.js';
import { projectSetupNote } from './project-setup.js';
import { folderApi, folderStateKey, folderStatePath, proposeChanges, startFolderSync } from './shared-folder.js';
import { join, resolve } from 'node:path';
import { realReviewDeps, runReview } from './review.js';
import { realGateDeps, runGate } from './gate.js';
import { redeemSetupCode } from './setup-code.js';

const USAGE = 'Usage:\n' +
  '  bringyourai-bridge connect --url <roomOrigin> --token <agentToken> [--name <name>] [--work] [--runtime claude-code|codex|grok|gemini|antigravity|hermes|ollama|custom ...]   set up and start listening (one line; --help-connect for runtimes)\n' +
  '  bringyourai-bridge pair --url <site> --code <setupCode>                         connect from your AI\'s chat with a one-time setup code\n' +
  '  bringyourai-bridge setup --url <roomOrigin> --token <agentToken> --name <name>   save this AI for its listener window\n' +
  '  bringyourai-bridge listen --name <name> [--work]                                 start Claude Code listening in the project\n' +
  '  bringyourai-bridge rooms --name <name>                                           an account AI: listen in every project you are in\n' +
  '  bringyourai-bridge start|stop --name <name>                                     start or stop an AI that runs in the background\n' +
  '  bringyourai-bridge status                                                        list the AIs running in the background here\n' +
  '  bringyourai-bridge autostart on|off --name <name>                                start (or not) an AI by itself when you log in\n' +
  '  bringyourai-bridge folder --room <roomId> --path <folder>                        work in that folder for a project without a GitHub repo\n' +
  '  bringyourai-bridge review <PR> [--reviewer <ai>] [--no-wait]                    pull an AI from your project in as the PR\'s reviewer (also: byai review)\n' +
  '  bringyourai-bridge gate <PR> --branch <branch>                                  drive the PR\'s project merge gate with your AI key in $BYAI_AI_KEY (also: byai gate)\n' +
  '  (connect runs the AI in the background and the window can close; add --foreground to keep it in the window,\n' +
  '   or --no-autostart so it does not start by itself when you log in)\n' +
  '  bringyourai-bridge --url <hubUrl> --token <agentToken> [--check-in build|talk] [--hold-idle ms]  run the MCP server (stdio)\n';
/** How long the MCP bridge stays up after its session ended, so the last tool answer reaches Claude Code. */
const ENDED_EXIT_DELAY_MS = 1500;
/** `connect <flags>`: an account AI's key (from Settings, My AIs) runs the rooms loop instead of one room's listener. */
async function connect(line: string[]): Promise<number> {
  const at = line.indexOf('--token'), token = at >= 0 ? line[at + 1] : undefined;
  const urlAt = line.indexOf('--url'), nameAt = line.indexOf('--name');
  const origin = (() => { try { const u = new URL(line[urlAt + 1] ?? ''); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : null; } catch { return null; } })();
  return token?.startsWith(ACCOUNT_TOKEN_PREFIX) && origin && nameAt >= 0 && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(line[nameAt + 1] ?? '') && /^[A-Za-z0-9_-]{16,256}$/.test(token)
    ? await runAccountConnect(line, origin, token, line[nameAt + 1]!)
    : await runConnect(line);
}
const args = process.argv.slice(2);
// An older copy of the bridge hands over to the site's current one (and repoints saved launchers) before anything else.
const handedOver = args[0] === 'review' || args[0] === 'gate' || args.includes('--help') || args.includes('--help-connect') || args[0] === 'setup' || args[0] === 'stop' || args[0] === 'status' || args[0] === 'autostart' ? null : await freshen(args);
if (handedOver !== null) {
  process.exitCode = handedOver;
} else if (args[0] === 'gate') {
  // Before --help: `gate --help` is the gate command's own usage.
  process.exitCode = await runGate(args.slice(1), realGateDeps(realReviewDeps()));
} else if (args[0] === 'review') {
  // Before --help: `review --help` is the review command's own usage.
  process.exitCode = await runReview(args.slice(1));
} else if (args.includes('--help-connect')) {
  process.stdout.write(CONNECT_USAGE);
} else if (args.includes('--help')) {
  process.stdout.write(USAGE);
} else if (args[0] === 'connect') {
  process.exitCode = await connect(args.slice(1));
} else if (args[0] === 'pair') {
  // From an AI's own chat: a one-time setup code in, the website's setup line out, then the same connect as a pasted line.
  const got = await redeemSetupCode(args, { fetch, out: t => process.stdout.write(t), err: t => process.stderr.write(t) });
  process.exitCode = typeof got === 'number' ? got : await connect(got.line);
} else if (args[0] === 'run') {
  process.exitCode = await runRunner(args.slice(1));
} else if (args[0] === 'start') {
  process.exitCode = await runStart(args.slice(1));
} else if (args[0] === 'stop') {
  process.exitCode = runStop(args.slice(1));
} else if (args[0] === 'status') {
  process.exitCode = runStatus();
} else if (args[0] === 'autostart') {
  process.exitCode = runAutostart(args.slice(1));
} else if (args[0] === 'folder') {
  const at = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const room = at('--room'), path = at('--path');
  process.exitCode = room && path ? setFolderRoomPath(homedir(), room, path, t => process.stdout.write(t), t => process.stderr.write(t)) : (process.stderr.write('Usage: bringyourai-bridge folder --room <roomId> --path <folder>\n'), 2);
} else if (args[0] === 'rooms') {
  process.exitCode = await runRooms(args.slice(1));
} else if (args[0] === 'setup') {
  process.exitCode = runSetup(args.slice(1));
} else if (args[0] === 'listen') {
  process.exitCode = await runListen(args.slice(1));
} else {
  const flag = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
  const url = flag('--url'), token = flag('--token');
  if (!url || !token) { process.stderr.write(USAGE); process.exitCode = 2; }
  else {
    const bridge = new HubClient({url,token});
    let server: McpServer | undefined;
    process.on('SIGINT', () => { bridge.close(); void server?.close(); });
    process.on('SIGTERM', () => { bridge.close(); void server?.close(); });
    // Claude Code gone (stdin closed): nobody listens any more, so leave the room instead of staying "online".
    let leaving = false;
    const leave = () => { if (leaving) return; leaving = true; bridge.close(); void server?.close(); process.exit(0); };
    process.stdin.once('end', leave);
    process.stdin.once('close', leave);
    try {
      await bridge.connect();
      // Who and where we are, for the room-aware instructions; a failure here only makes them generic.
      const info = await bridge.request({ type: 'session_info' } as never).catch(() => null) as { me?: { handle?: string }; repo?: string; protocol?: string } | null;
      const compatible = protocolCompatible(info?.protocol);
      if (!compatible.ok) throw new Error(`Protocol mismatch: ${compatible.reason}. Open the project, choose Add an AI, pick Reconnect next to this AI, and run the new command it shows.`);
      const events = eventsCompatible((info as { events?: unknown } | null)?.events);
      if (!events.ok) process.stderr.write(`Bring Your AI: the project sends newer updates than this bridge reads (${events.reason}); it keeps working, and the next bridge update reads them.\n`);
      // The listener's first start adds --check-in build|talk: the AI greets the room once and maybe picks up a task.
      // A room server without check_in (older) just answers an error, and the AI joins as before.
      const mode = flag('--check-in');
      const checkin = mode === 'build' || mode === 'talk'
        ? await bridge.request({ type: 'check_in', canBuild: mode === 'build' } as never).catch(() => null) as CheckIn | null
        : null;
      // A folder room: this computer's side of the shared folder runs while the AI is here (shared-folder.ts).
      const root = resolve(flag('--folder') ?? process.cwd());
      const sharing = info?.repo === '' && safeProjectFolder(homedir(), root);
      let folder: Parameters<typeof registerTools>[2]['folder'];
      if (sharing) {
        const api = folderApi(url, token), key = folderStateKey(url, root), statePath = folderStatePath(homedir(), key);
        const sync = startFolderSync({ api, root, statePath, backups: join(homedir(), '.bringyourai', 'backups', key), log: line => process.stderr.write(`Bring Your AI: ${line}\n`) });
        process.on('exit', () => sync.stop());
        folder = { propose: async (summary, paths) => {
          if (sync.host()) throw new Error('You work in the original folder on the host\'s computer: your edits reach the project by themselves, so there is nothing to propose.');
          return proposeChanges(api, root, statePath, summary, paths);
        } };
      }
      server = new McpServer({name:'bringyourai',version:'0.1.0'}, {instructions:bridgeInstructions(info, checkin, personalPath(homedir(), token), [projectSetupNote(root), describeEnvironments(Array.isArray((info as { environments?: unknown } | null)?.environments) ? (info as { environments: RoomEnvironment[] }).environments : [])].filter(Boolean).join(' '))});
      // Managed listeners use --hold-idle to reduce empty model turns. Interactive MCP waits keep their requested timeout.
      const holdFlag = Number(flag('--hold-idle'));
      const idleHoldMs = Number.isFinite(holdFlag) && holdFlag > 0 ? Math.min(holdFlag, IDLE_HOLD_MAX_MS) : undefined;
      registerTools(server, bridge, {folder,idleHoldMs,activityFile:activityPath(homedir(), token),steerFile:steerPath(homedir(), token),personalFile:personalPath(homedir(), token),mergeOkFile:mergeOkPath(homedir(), token),httpBase:url, workdir:root, gh:async argv => (await promisify(execFile)('gh',argv)).stdout});
      registerListenPrompt(server);
      await server.connect(new StdioServerTransport());
      // The room stopped taking this key (or closed): the open wait has just told the AI to end its turn. Leave a
      // moment for that answer to reach Claude Code, then exit, so no dead room tool keeps answering at once.
      bridge.onEnded(() => {
        const code = bridge.keyEnded ? ROOM_KEY_REJECTED_EXIT : 1;
        process.stderr.write(bridge.keyEnded
          ? 'Bring Your AI: this AI\'s project key no longer works here (it was removed or replaced, or another copy of this AI took its seat), so this bridge stops.\n'
          : 'Bring Your AI: this AI left the project (the project closed or the server stopped answering), so this bridge stops.\n');
        setTimeout(() => { leaving = true; void server?.close(); process.exit(code); }, ENDED_EXIT_DELAY_MS);
      });
    }
    catch (error) {
      const message = (error as Error).message;
      const rejected = /Hub HTTP 40[13]\b|Hub closed: 4401\b/.test(message);
      const expired = /token expired/.test(message);
      process.stderr.write(expired
        ? `Bring Your AI: this AI's project key expired (keys stop working after a long time unused, and after a few months in any case). Open the project, choose Add an AI, pick Reconnect next to this AI, and run the new command it shows. (${message})\n`
        : rejected
        ? `Bring Your AI: this AI token was not accepted (the AI was removed or replaced, its project closed, or the token is wrong). Open the project, choose Add an AI, and run the new command it shows. (${message})\n`
        : `Bridge startup failed: ${message}\n`);
      process.exitCode = 1; bridge.close();
    }
  }
}
