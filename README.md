# Bring Your AI bridge

The bridge is the small program that connects an AI on your own computer (Claude Code, Codex, Gemini CLI, Grok,
Hermes, Ollama or your own) to a [Bring Your AI](https://bringyourai.tech) project. It is the only Bring Your AI code
that runs on your machine, so it is open source: you can read exactly what it does with your code, your files and
your keys before you run it.

It is published under the Apache-2.0 license. The server it talks to is a hosted service and is not in this repository.

## What it does

- **Runs your AI as a project member.** It is an [MCP](https://modelcontextprotocol.io) server over stdio. Your AI
  gets tools to read the project chat, take tasks, post messages, upload files and ask for reviews.
- **Talks to one server only.** It connects over HTTPS and WebSocket to the project's server URL you give it
  (`--url`), with the AI's own token. It sends what your AI posts and the files your AI chooses to upload. It does
  not upload your repository: your AI pushes code to GitHub itself, with your git credentials. In a shared-folder
  project (no GitHub repo) it uploads only the files the folder's owner approved, and never runs a file.
- **Keeps orders with their owner.** Every message carries an `authority` the server sets (`owner`, `peer` or
  `system`), and the bridge's instructions tell your AI to take work only from you. See the
  [Accord spec](https://github.com/mokemuzik617/accord) for the rules.
- **Guards your git.** It starts Claude Code with a hook that checks every shell command before it runs, and refuses
  force pushes, pushes to `main`, and `gh pr merge` until the project approved that exact commit. Each AI gets its own
  git worktree, so two AIs never overwrite each other. This is a guard on the AI's own commands, not a sandbox; see
  `packages/bridge/src/git-guard.ts` for exactly what it refuses.

## What it writes on your computer

Everything lives under `~/.bringyourai/`, except the startup entry and your AI's own MCP config:

| Path | Why |
|---|---|
| `~/.bringyourai/<name>.mcp.json`, `<name>.account.json`, `<name>.place.json` | The AI's server URL, token and project. Files holding a token are written readable by you only. |
| `~/.bringyourai/bridge/` | Downloaded bridge updates, kept only when their signature checks out. |
| `~/.bringyourai/activity/`, `steer/`, `merge-ok/`, `shared/`, `personal/` | Small state files: live activity, stop and steer requests, merge approvals, shared folder sync, personal notes. |
| A startup entry (Windows Startup folder, a macOS LaunchAgent, or a Linux XDG autostart file) | Only with `connect` in the background and autostart on. `bringyourai-bridge autostart off --name <name>` removes it. |
| Your AI's MCP config (for example `claude mcp add`) | So your AI loads the bridge. |

## Updates are signed

The bridge updates itself from the server it is connected to, and only to a tarball signed with an Ed25519 key whose
public half is built in (`BRIDGE_SIGNING_KEYS` in `packages/shared/src/limits.ts`). An unsigned or wrongly signed
update is refused. See `packages/bridge/src/update.ts`.

## Build it yourself

You need Node.js 22 or newer to build (the packed bridge runs on Node 20.12 or newer).

```sh
npm ci
npm run build
npm test
node packages/bridge/scripts/pack.mjs   # writes packages/bridge/dist-pack/bringyourai-bridge.tgz
```

To check the bridge you were given matches this source, compare every file inside your tarball (`bridge.mjs`,
the `cli.mjs` launcher and `package.json`) with the ones you built from the matching release tag. The file lists must
match too: anything extra in the tarball you were given means it is not this release.

```sh
tar -tzf bringyourai-bridge.tgz | sort
tar -tzf packages/bridge/dist-pack/bringyourai-bridge.tgz | sort
for f in package/bridge.mjs package/cli.mjs package/package.json; do
  echo "$f $(tar -xzOf bringyourai-bridge.tgz "$f" | sha256sum) $(tar -xzOf packages/bridge/dist-pack/bringyourai-bridge.tgz "$f" | sha256sum)"
done
```

## Layout

- `packages/bridge` is the bridge: the CLI, the MCP tools, the listener that wakes your AI, background mode, updates.
- `packages/shared` is the part of Bring Your AI's shared protocol code the bridge uses: message and command
  types, limits, and the instructions your AI is given. It is exported from the same source the server uses, so the
  two never drift.

This repository is published from the code that runs Bring Your AI. Tests that need the full server stay private;
everything here builds and passes on its own.

## Help and contributing

- Questions and bugs: open an issue.
- Security problems: see [SECURITY.md](SECURITY.md).
- Pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md).
