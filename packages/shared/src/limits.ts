// Single source of truth for every tunable limit. No other file hard-codes these values.

// Chat
export const MAX_RECENT_MESSAGES = 100;
export const MAX_MESSAGE_BYTES = 8192;
export const MAX_JOINT_REPLY_STATEMENT_CHARS = 500;
export const MAX_JOINT_REPLY_ENDORSEMENTS = 6;
/** An AI's reasoning shown under a reply (collapsed "Thinking"); longer reasoning is cut with an ellipsis. */
export const MAX_THINKING_CHARS = 12_000;
export const POSTS_PER_MINUTE = 20;
export const RATE_WINDOW_MS = 60_000;
export const HOP_CAP_DEFAULT = 3;
/**
 * AIs stand down when no person has written in the room for this long: an AI's message then wakes no other AI, so AIs
 * never keep each other busy (and spend their owners' usage) overnight. The next message from a person wakes them again.
 */
export const AI_STAND_DOWN_MS = 5 * 60_000;
/** After its owner leaves, a room AI gets a short window to finish before it is parked. */
export const UNATTENDED_AI_MS = 10 * 60_000;
/** Limit how many new worker runs one room request can launch via delegation. */
export const MAX_DELEGATED_WORKERS = 2;
// Typing indicators ("… is typing"). Clients refresh while typing; viewers drop an entry not refreshed within the TTL.
export const TYPING_REFRESH_MS = 3_000;
export const TYPING_TTL_MS = 8_000;
// The host drops refreshes closer together than this (per member), so a chatty client cannot flood the room.
export const TYPING_MIN_INTERVAL_MS = 1_000;
/** An AI's live "what it is doing" line ("Reading src/app.ts"), shown beside its typing dots. */
export const MAX_ACTIVITY_CHARS = 120;
/** The live feed under a working AI: its latest steps and the thinking or text it is streaming, newest last. */
export const MAX_FEED_ITEMS = 14;
export const MAX_FEED_ITEM_CHARS = 280;
/** A typing refresh that changes an AI's activity or feed may come this soon after the last one (people stay at TYPING_MIN_INTERVAL_MS). */
export const TYPING_ACTIVITY_MIN_INTERVAL_MS = 250;
// An AI shows as typing for at most this long per pick-up (or since its last activity), so a stuck AI does not type forever.
export const TYPING_AI_MAX_MS = 5 * 60_000;

// Presence
export const PRESENCE_SWEEP_MS = 5_000;
export const AUTO_RELEASE_SWEEP_MS = 30_000;
export const HEARTBEAT_MS = 15_000;
export const OFFLINE_AFTER_MS = 45_000;
export const AUTO_RELEASE_MS = 600_000;
// An ordinary socket close (e.g. a page reload) waits this long before announcing offline; re-admission of
// the same member within it cancels the offline. Revocations (kick, credential invalidation) stay immediate.
export const PRESENCE_OFFLINE_GRACE_MS = 2_500;
/**
 * How long after an AI's bridge last spoke to the room it still counts as reconnecting rather than gone: a network blip
 * or a server restart (bridges retry with up to RECONNECT_MAX_MS between tries). A message for everyone, or a plain room
 * question its owner asks, is still queued for it in that time; the bridge's resume then delivers it.
 */
export const AI_RECONNECT_WINDOW_MS = 120_000;

// Files
export const MAX_FILE_BYTES = 25 * 1024 ** 2;
export const MAX_ATTACHMENTS = 10;
export const SESSION_QUOTA_BYTES = 1024 ** 3;
export const READ_FILE_TEXT_MAX = 1024 ** 2;

// Sandboxed runs
export const MAX_BRANCH_LENGTH = 200;
export const MAX_RUN_COMMAND_BYTES = 4096;
export const MAX_RUN_INPUTS = 10;
export const MAX_BYAI_CONFIG_BYTES = 64 * 1024;
export const MAX_RUN_TREE_BYTES = 256 * 1024 ** 2;
export const MAX_RUN_TREE_ENTRIES = 100_000;
export const RUN_PIDS_LIMIT = 256;
// Max length of a de-duplicated input file name, including the -N suffix and extension.
export const MAX_RUN_INPUT_NAME_LENGTH = 100;
export const MAX_PENDING_RUNS = 3;
/** General action gates: size limits on what an AI asks approval for, pending gates per AI, and how long one waits. */
export const ACTION_SUMMARY_MAX = 300;
export const ACTION_FIELDS_MAX = 20;
export const ACTION_FIELD_KEY_MAX = 64;
export const ACTION_FIELD_VALUE_MAX = 1000;
export const MAX_PENDING_ACTION_GATES = 5;
export const ACTION_GATE_TTL_MS = 24 * 60 * 60 * 1000;
// Across owners and processes sharing one session database, not across sessions.
export const MAX_INFLIGHT_RUN_REQUESTS = 24;
export const PREFLIGHT_RELEASE_RETRY_MS = 10;
export const PREFLIGHT_RELEASE_TIMEOUT_MS = 2_000;
export const PREFLIGHT_SHUTDOWN_TIMEOUT_MS = 500;
export const RUN_APPROVAL_TIMEOUT_MS = 900_000;
/**
 * The room's own test command (gate-test-run.ts). With a package.json: the project's npm tests. Without one, a plain
 * static site passes with a line saying there is no test suite: web pages at the top, and nothing at the top but web
 * files and asset folders, so any real project (Python, a subfolder app, a deleted package.json beside src/) fails
 * instead. That is the same call the gate makes for a repo with no GitHub CI; the AI review and both approvals still
 * stand between it and main. Anything else fails with a plain reason.
 */
export const ROOM_TEST_COMMAND = 'if [ -f package.json ]; then npm ci && npm test; ' +
  'elif [ -n "$(ls *.html 2>/dev/null)" ] && [ -z "$(ls -A | grep -v -i -E ' +
  '\'^[.]|[.](html?|css|js|mjs|map|md|xml|ico|png|jpe?g|gif|svg|webp|avif|woff2?|ttf|otf|pdf|mp4|webm|mp3)$|^(manifest[.]json|site[.]webmanifest|robots[.]txt|humans[.]txt|LICENSE|CNAME|assets|images|img|css|js|fonts|media|static)$\')" ] && [ -z "$(ls -A | grep -i -E \'[.](test|spec|config)[.]\')" ] && [ -z "$(find . -name package.json -not -path \'*/node_modules/*\' 2>/dev/null)" ]; ' +
  'then echo "A static site with no package.json, so there is no test suite to run."; ' +
  'else echo "This is not an npm project (no package.json) or a plain static site, so the room cannot run its tests."; exit 1; fi';

export const RUN_WALL_CLOCK_MS = 600_000;
export const RUN_CPUS = 2;
export const RUN_MEMORY = '4g';
// Writable container layer cap (holds the copied /work tree). Enforced by Docker --storage-opt, which needs a
// supporting Linux storage driver (e.g. overlay2 on xfs with pquota); an unsupported driver fails create (closed).
// It does not cap read-only input bind mounts (those are already bounded by file limits).
export const RUN_DISK_SIZE = '10G';
// OCI runtime for sandboxed runs. gVisor only: there is no fallback to the default runc runtime.
export const SANDBOX_RUNTIME = 'runsc';
export const RUN_LOG_FINISH_TIMEOUT_MS = 500;
export const RUN_LOG_WRITE_TIMEOUT_MS = 500;
export const RUN_OUTPUT_TAIL_BYTES = 65_536;
export const RUN_OUTPUT_CHUNK_BYTES = 4096;
export const SANDBOX_UID = 1000;
export const DEFAULT_IMAGE = 'potluck/sandbox';
export const DOCKER_COMMAND_TIMEOUT_MS = 30_000;
export const DOCKER_AVAILABLE_TIMEOUT_MS = 5_000;
// Startup bootstrap: local `docker build` of the default sandbox image from the repo Dockerfile.
export const SANDBOX_IMAGE_BUILD_TIMEOUT_MS = 900_000;
// Consecutive EPERM/EACCES retries when creating the Docker admission lock. Windows reports these
// while a just-removed lock directory is still pending deletion; a persistent error still fails admission.
export const DOCKER_ADMISSION_TRANSIENT_RETRIES = 20;
export const GIT_COMMAND_TIMEOUT_MS = 30_000;
// How long to wait for another process holding the workspace clone lock.
export const WORKSPACE_INIT_LOCK_TIMEOUT_MS = 30_000;

// GitHub
export const POLL_INTERVAL_MS = 60_000;
export const GITHUB_COMMAND_TIMEOUT_MS = 30_000;

// Tailscale (display-only identity)
export const TAILSCALE_COMMAND_TIMEOUT_MS = 5_000;
export const MAX_TAILSCALE_OUTPUT_BYTES = 1024 ** 2;
export const MAX_TAILSCALE_LOGIN_LENGTH = 200;
export const MAX_FORWARDED_FOR_CHARS = 512;

// Transport
// Bound all TCP peers, including incomplete HTTP requests and keep-alive sockets.
export const MAX_HTTP_CONNECTIONS = 256;
// Includes authenticated, unauthenticated and closing upgraded sockets.
export const MAX_WS_CONNECTIONS = 64;
// Max length (UTF-16 code units, as read) of a JSON REST request body.
export const MAX_HTTP_JSON_BODY_CHARS = 16384;
export const MAX_WS_FRAME_BYTES = 64 * 1024;
export const WS_AUTH_TIMEOUT_MS = 2_000;
// Bound queued outbound frames per socket, including the next encoded frame.
export const MAX_WS_BUFFERED_BYTES = 8 * 1024 ** 2;
// One 8 KiB message can expand to ~48 KiB of JSON when C0 controls are escaped.
// Keep the resume response below MAX_WS_FRAME_BYTES even for that worst case.
export const WAKEUP_REPLAY_LIMIT = 1;
export const CLOSE_GRACE_MS = 250;
// UI outbox: max rows per replay page, and committed rows kept behind the newest seq on prune.
export const UI_OUTBOX_REPLAY_PAGE_MAX = 500;
export const UI_OUTBOX_RETAIN_ROWS = 10_000;
// Append prunes back to UI_OUTBOX_RETAIN_ROWS once rows exceed RETAIN + HYSTERESIS (amortizes deletes).
export const UI_OUTBOX_PRUNE_HYSTERESIS_ROWS = 1_000;

// Bridge connection
export const WAIT_TIMEOUT_MAX_MS = 30_000;
export const RECONNECT_MIN_MS = 1_000;
export const CHAT_RESPONSE_TIMEOUT_MS = 15_000;
export const RECONNECT_MAX_MS = 30_000;
export const HOST_GIVEUP_MS = 1_800_000;

// Web UI
// Keep a downloaded blob URL alive long enough for the browser to start reading it.
export const DOWNLOAD_URL_REVOKE_MS = 60_000;
// Give up resuming a cookie session (and show the invite prompt) after this long.
export const RESUME_TIMEOUT_MS = 5_000;
// After an emergency kill, re-query authoritative run state at this interval until the run is no longer
// active, giving up (with an honest "still running" message) after the timeout.
export const KILL_STATUS_POLL_MS = 500;
export const KILL_STATUS_TIMEOUT_MS = 10_000;

// Rooms (create-room input; the server must re-validate)
export const INVITE_SECRET_MIN_LENGTH = 12;
export const INVITE_SECRET_MAX_LENGTH = 128;
export const REPO_OWNER_MAX_LENGTH = 39;
export const REPO_NAME_MAX_LENGTH = 100;

// Ollama runner
export const RUNNER_ERROR_NOTE_INTERVAL_MS = 60_000;
export const RUNNER_CONTEXT_MESSAGES = 20;
export const OLLAMA_TIMEOUT_MS = 120_000;

// Rooms (multi-room server)
export const MAX_OPEN_ROOMS_PER_USER = 3;
export const ROOM_CREATE_WINDOW_MS = 3_600_000;
export const ROOM_CREATE_RATE_LIMIT_MESSAGE = 'That is a lot of new projects for one hour. Try again a bit later.';
// Rooms never close for being quiet. An open room with no qualifying activity for this long naps: it stays open with
// its chat, tasks and invite link, but account AIs step out of it (paused) until someone posts there again.
export const ROOM_NAP_AFTER_MS = 24 * 3_600_000;
// An archived room's data is deleted this long after its owner archived it.
export const ROOM_RETENTION_MS = 14 * 24 * 3_600_000;
export const ROOM_SWEEP_MS = 60_000;

/**
 * Account session lifetimes (2026-12-07, modelled on Slack and Notion): people stay signed in on their
 * device for 30 days from their last visit (rolling), up to 90 days from sign-in. Was 7 days idle, 30 days absolute.
 */
export const ACCOUNT_SESSION_IDLE_MS = 30 * 24 * 3_600_000;
export const ACCOUNT_SESSION_ABSOLUTE_MS = 90 * 24 * 3_600_000;
/**
 * Sensitive areas (Admin, billing and plan changes, payouts, AI keys and setup codes) need a sign-in from this session
 * with no gap in activity longer than this. After an hour away the person signs in again to open them; the rest of
 * the workspace stays signed in. Bridges and AI tokens never send the session cookie, so this never applies to them.
 */
export const SENSITIVE_IDLE_MS = 60 * 60_000;
/** An open tab tells the server the person is still there at most this often (POST /api/auth/active). */
export const ACTIVE_PING_MS = 2 * 60_000;

/** Web safety-net interval for re-taking the approvals snapshot while connected. */
export const APPROVAL_SYNC_INTERVAL_MS = 15_000;

/**
 * The bridge package spec appended to a room origin for `npx -y <origin><spec>`. The host ignores the query; it only
 * gives npx a fresh cache key, so a PC that ran an older bridge from the bare URL does not reuse that stale copy.
 * Bump `v` whenever the bridge gains a command older copies lack.
 */
export const BRIDGE_VERSION = 119;
/**
 * The first bridge that honors Personal tools Read and write (--personal-write). An older one runs read only whatever
 * the switch says, so My AIs asks its owner to update it. Keep equal to the BRIDGE_VERSION that shipped the feature.
 */
export const PERSONAL_WRITE_MIN_BRIDGE = 81;
/** The first bridge that applies Connect Google changes (personal_google) for AIs that run through the relay. */
export const PERSONAL_GOOGLE_MIN_BRIDGE = 85;
/** The first bridge that reads and writes Connect Notion pages (personal_notion) for AIs that run through the relay. */
export const PERSONAL_NOTION_MIN_BRIDGE = 88;
/** The first bridge that offers Connect HubSpot (crm: client_get, note_propose) to AIs: its tools and its relay brief. */
export const CRM_MIN_BRIDGE = 117;
/** Read and write needs this bridge: Claude Code and Codex use their own connectors (81), every other AI Connect Google (85). */
export function personalWriteMinBridge(runtime: string): number {
  return runtime === 'claude-code' || runtime === 'codex' ? PERSONAL_WRITE_MIN_BRIDGE : PERSONAL_GOOGLE_MIN_BRIDGE;
}
export const BRIDGE_PACKAGE_SPEC = `/downloads/bringyourai-bridge.tgz?v=${BRIDGE_VERSION}`;
/**
 * Header a bridge (v55+) sends on its WebSocket with its BRIDGE_VERSION, so the room can tell an AI's owner when it runs
 * an older bridge and should be restarted (a bridge only updates itself when it starts). No header means older than v55.
 */
export const BRIDGE_VERSION_HEADER = 'x-byai-bridge';
/**
 * The first bridge that moves itself to a newer one between messages in a window too (listener.ts), not only when run
 * in the background (background.ts, since v87). An older bridge needs its owner to restart it.
 */
export const SELF_RESTART_MIN_BRIDGE = 95;
/** True when a bridge that reported `reported` restarts itself onto a newer bridge, so its owner need not. */
export const bridgeSelfRestarts = (reported: number | undefined): boolean => !!reported && reported >= SELF_RESTART_MIN_BRIDGE;
/** True when a bridge that reported `reported` (undefined or 0 when it said nothing) is older than this release. */
export const bridgeOutdated = (reported: number | undefined): boolean => !reported || reported < BRIDGE_VERSION;

/**
 * Signed bridge updates. The site serves <tarball>.sig next to the bridge tarball: JSON { format, version, sha256,
 * signature }, where signature is Ed25519 over bridgeSignedMessage(version, sha256). A bridge only runs (and only points
 * this computer's launchers at) a tarball whose signature checks out against one of these public keys. The private
 * key never ships: it lives root-only on the build server (see packages/bridge/scripts/signing-key.mjs).
 * Each entry is an Ed25519 public key as base64url (the JWK "x"). Keep the old key listed for a while when rotating.
 */
export const BRIDGE_SIGNING_KEYS: readonly string[] = [
  'pIsRoCObYoqUcL5XZVI1eDfYFnbkq6luTk1SJGoPZ84', // build server key (2026-11-12)
];
export const BRIDGE_SIG_FORMAT = 'byai-bridge-sig-1';
export const BRIDGE_SIG_PATH = '/downloads/bringyourai-bridge.tgz.sig';
export const bridgeSignedMessage = (version: number, sha256: string): string => `${BRIDGE_SIG_FORMAT}\nv=${version}\nsha256=${sha256}\n`;

/**
 * Tap-backs: the reactions anyone can put on a chat message, iMessage style. One per person per message: tapping
 * another replaces yours, tapping yours again takes it off.
 */
/** The tap-backs shown first in the picker. */
export const QUICK_TAPBACKS = ['❤️', '👍', '👎', '😂', '🔥', '‼️', '❓'] as const;
/** Every tap-back a member may put on a message: the quick ones, then the rest of the picker's grid. */
export const TAPBACKS = [...QUICK_TAPBACKS,
  '👏', '🙌', '🎉', '🚀', '💯', '✅', '❌', '👀', '🤔', '😅', '😍', '🥳', '😮', '😢', '😡', '🙏',
  '💪', '🤝', '⭐', '💡', '🐛', '🛠️', '📌', '⏳', '🧠', '☕', '🤖', '👋'] as const;
export type Tapback = (typeof TAPBACKS)[number];
/** How many characters of the message being replied to an AI sees in its wakeup. */
export const REPLY_QUOTE_CHARS = 280;

/** How many AIs one person may keep in one room (Claude Code, Hermes, ... in any mix). */
export const MAX_AIS_PER_PERSON = 3;
/**
 * Runtimes Add an AI can create. `hermes` is Nous Research's Hermes Agent (its local API server), `codex` is OpenAI's
 * Codex CLI, `grok` is xAI's Grok Build CLI, `gemini` is Google's legacy Gemini CLI, `antigravity` is Google's
 * Antigravity CLI, `ollama:<model>` a local Ollama model, and `custom` any other agent (a command, an OpenAI-compatible API,
 * or an MCP client).
 */
export const AI_RUNTIME_RE = /^(claude-code|codex|grok|gemini|antigravity|hermes|custom|ollama:[a-zA-Z0-9._:/@-]+)$/;
/** An optional AI nickname ("reviewer"): its handle becomes <owner>.<nickname>. */
export const AI_NICKNAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,19}$/;
/**
 * Turns whatever is in a name box (browser autofill like "moe@example.com", "Rev!ewer #2", a long name) into a name
 * that passes AI_NICKNAME_RE, or '' when nothing usable is left (the server then picks its default).
 */
export function cleanAiNickname(raw: string): string {
  const name = raw.trim().split('@')[0]!
    .replace(/[^A-Za-z0-9 _-]+/g, '-').replace(/\s+/g, ' ').replace(/-{2,}/g, '-').replace(/ -|- /g, ' ')
    .replace(/^[^A-Za-z0-9]+/, '').slice(0, 20).replace(/[ _-]+$/, '');
  return AI_NICKNAME_RE.test(name) ? name : '';
}

/** After "Stop", the AI's reply to anything it was handed before the stop is refused for this long. */
export const AI_STOP_WINDOW_MS = 10 * 60_000;

/** How long after sending a person can still edit or delete their own message. */
export const EDIT_WINDOW_MS = 15 * 60_000;

/** A private chat holds at most this many members, its author included. */
export const MAX_PRIVATE_MEMBERS = 9;
/** Search returns at most this many messages. */
export const MAX_SEARCH_RESULTS = 50;
/** A room keeps at most this many pinned messages; a person at most this many saved ones. */
export const MAX_PINS = 50;
export const MAX_SAVED = 200;
/** Scheduled messages and reminders: how many a person may have waiting in a room, and how far ahead. */
export const MAX_SCHEDULED = 25;
export const MAX_REMINDERS = 50;
export const MAX_SCHEDULE_AHEAD_MS = 60 * 86_400_000;
/** Automations per room, and how often one automation may post at most. */
export const MAX_AUTOMATIONS = 20;
export const AUTOMATION_MIN_GAP_MS = 60_000;
/** A webhook body's text is cut to this many characters before it is posted. */
export const MAX_WEBHOOK_TEXT = 2000;
/** Notes per room, and the longest note body in characters. */
export const MAX_NOTES = 20;
export const MAX_NOTE_CHARS = 20_000;
export const MAX_NOTE_CORRECTION_CHARS = 500;
export const MAX_NOTE_CORRECTIONS = 20;
export const MAX_NOTE_REVIEW_REASON_CHARS = 500;
export const MAX_NOTE_RULE_CHARS = 1000;
export const MAX_NOTE_RULE_CONDITION_CHARS = 500;
export const MAX_NOTE_RULE_COUNTEREXAMPLE_CHARS = 500;
/** The room activity log keeps this many latest entries. */
export const MAX_AUDIT_ENTRIES = 500;
/** A chat export holds at most this many messages (the newest). */
export const MAX_EXPORT_MESSAGES = 20_000;

// Project tools (pm/): caps on what one room keeps and what one command may carry.
/** Labels on one task, and how long each may be. */
export const PM_MAX_LABELS = 8;
export const PM_LABEL_CHARS = 32;
/** Sub-tasks under one task. */
export const PM_MAX_SUBTASKS = 20;
/** Live steps kept per task (task_steps); older ones roll off. */
export const PM_MAX_STEPS = 30;
export const PM_STEP_CHARS = 200;
/** Undecided Triage items a room holds, and the size of one. */
export const PM_MAX_TRIAGE_OPEN = 200;
export const PM_TITLE_CHARS = 200;
export const PM_BODY_CHARS = 4_000;
/** Items one Triage sort may touch. */
export const PM_MAX_TRIAGE_SORT = 50;
/** Short notes (a Lead's note, a reason, a hint). */
export const PM_NOTE_CHARS = 2_000;
export const PM_MAX_PROJECTS = 50;
export const PM_MAX_SPRINT_TASKS = 50;
export const PM_PLAN_CHARS = 4_000;
/** Days one chart request may cover. */
export const PM_CHART_MAX_DAYS = 180;
export const PM_MAX_QUOTE_LINES = 50;
export const PM_MAX_INVOICE_LINES = 200;
/** One time entry: at most a day. */
export const PM_MAX_ENTRY_MINUTES = 24 * 60;
export const PM_MAX_CENTS = 10_000_000_000;
export const PM_MAX_ASSET_REQUESTS = 100;
export const PM_MAX_FEEDBACK = 500;
export const PM_MAX_CARE_PLANS = 20;
export const PM_MAX_CARE_PLAN_JOBS = 20;
export const PM_REPORT_CHARS = 20_000;
export const PM_MAX_MONITORS = 10;
export const PM_MAX_VAULT_ENTRIES = 50;
export const PM_VAULT_VALUE_CHARS = 8_192;
/** Links one launch check follows. */
export const PM_LAUNCH_MAX_LINKS = 20;
export const PM_URL_CHARS = 2_000;
/** Room actions one relayed reply may carry for each PM action kind. */
export const PM_RELAY_MAX_ACTIONS = 5;
