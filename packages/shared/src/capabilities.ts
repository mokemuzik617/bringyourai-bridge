import type { ClientCommand } from './protocol.js';
import type { Member } from './model.js';

/**
 * Room capabilities (Accord v0.1 section 4): what an AI may do in a room, decided by the room server and enforced on
 * every command. What an AI may do on its owner's own computer (`--work`, Talk and review vs Build) is the owner's
 * grant and lives in the bridge, not here.
 */
export type Capability = 'read' | 'chat' | 'tasks' | 'run.request' | 'review' | 'approval.request';
export const AI_CAPABILITIES: readonly Capability[] = Object.freeze(['read', 'chat', 'tasks', 'run.request', 'review', 'approval.request']);

/** The capability each AI-reachable command needs. Session plumbing (connect, resume, ack, typing) needs none. */
export const COMMAND_CAPABILITY: Readonly<Partial<Record<ClientCommand['type'], Capability>>> = Object.freeze({
  read_recent: 'read', thread_brief: 'read', list_tasks: 'read', get_run: 'read', merge_status: 'read', search_messages: 'read', search_project: 'read', note_history: 'read', note_corrections: 'read', list_note_review: 'read', list_pinned: 'read',
  read_room_checkpoint: 'read', read_room_context: 'read', get_room_functions: 'read', call_room_function: 'read',
  update_note_review: 'chat', set_pinned: 'chat', set_saved: 'chat', list_saved: 'chat', schedule_message: 'chat', list_scheduled: 'chat', cancel_scheduled: 'chat', set_reminder: 'chat', list_reminders: 'chat',
  list_automations: 'chat', save_automation: 'chat', delete_automation: 'chat', run_automation: 'chat', reset_webhook: 'chat', export_messages: 'chat', list_audit: 'chat', list_notes: 'read', ai_folder_list: 'read', ai_folder_read: 'read', ai_folder_write: 'chat', ai_folder_delete: 'chat', read_owner_notes: 'chat', personal_google: 'chat', personal_notion: 'chat', crm: 'chat', list_overnight: 'chat', start_overnight: 'chat', stop_overnight: 'chat', dismiss_overnight: 'chat', get_standup: 'chat', set_standup: 'chat', post_standup: 'chat', get_discord: 'chat', set_discord: 'chat', discord_link_code: 'chat', get_slack: 'chat', set_slack: 'chat', slack_link_code: 'chat', slack_install_start: 'chat', list_previews: 'read', peek_site: 'read', get_deploy: 'chat', set_deploy: 'chat', deploy_task: 'chat', get_main_lock: 'chat', set_main_lock: 'chat', set_room_functions: 'chat', room_replay: 'chat', get_showcase: 'chat', set_showcase: 'chat', repo_xray: 'chat', ask_code: 'chat', set_ai_answers: 'chat', save_note: 'chat', delete_note: 'chat', get_costs: 'read', list_battles: 'read', start_battle: 'tasks', pick_battle_winner: 'tasks', cancel_battle: 'tasks',
  send_message: 'chat', send_owner_message: 'chat', owner_features: 'chat', pick_up_chat: 'chat', set_usage_limit: 'chat', pass_chat_turn: 'chat', react: 'chat', ui_snapshot: 'chat', ui_replay: 'chat',
  check_in: 'chat', create_task: 'tasks', claim_task: 'tasks', update_task: 'tasks', release_task: 'tasks',
  delegate_task: 'tasks', report_delegated_task: 'tasks',
  request_run: 'run.request', list_active_runs: 'run.request',
  request_review: 'review', submit_review: 'review', submit_pr_review: 'review', review_diff: 'review', pr_review_diff: 'review', request_merge: 'review',
  request_approval: 'approval.request', approval_status: 'read',
  // Room operations (room-ops.ts): AIs read environments, the change window and team file references, and report
  // whether a team file opened; everything else there is the host's (human only in dispatch).
  get_environments: 'chat', get_change_window: 'chat', list_artifact_refs: 'chat', report_artifact_status: 'chat',
  set_environments: 'chat', open_change_window: 'chat', close_change_window: 'chat', preview_id_map: 'chat', apply_id_map: 'chat', list_id_maps: 'chat',
  revert_id_map: 'chat', hand_off_automation: 'chat', accept_automation: 'chat', add_artifact_ref: 'chat', remove_artifact_ref: 'chat',
  get_room_setup: 'chat', check_room_setup: 'chat',
  list_track_records: 'read', get_bounty: 'read', set_pair_cam: 'chat', get_pair_cam: 'chat', room_recap: 'chat', set_bounty: 'chat',
  // Project tools (pm/): AIs read and propose; people decide. Every AI-facing one needs only read or chat, so server-run
  // (cloud) AIs can do them too. A pm_* command with no entry here is refused to every AI by the PM router.
  pm_task_steps: 'read', pm_triage_list: 'read', pm_project_list: 'read', pm_sprint_list: 'read', pm_chart: 'read', pm_cr_list: 'read',
  pm_feedback_list: 'read', pm_asset_list: 'read', pm_quote_list: 'read', pm_quote_get: 'read', pm_report_list: 'read', pm_brand_get: 'read',
  pm_care_plan_list: 'read', pm_env_list: 'read', pm_pipeline: 'read', pm_health: 'read', pm_launch_checks: 'read', pm_vault_list: 'read', pm_shots_list: 'read', pm_analytics: 'read', pm_wiki_list: 'read', pm_wiki_search: 'read', pm_wiki_read: 'read',
  pm_task_meta_set: 'chat', pm_subtask_add: 'chat', pm_triage_add: 'chat', pm_triage_sort: 'chat', pm_triage_plan: 'chat', pm_sprint_propose: 'chat', pm_project_update_add: 'chat',
  pm_cr_size: 'chat', pm_quote_draft: 'chat', pm_quote_lines: 'chat', pm_report_save_draft: 'chat', pm_env_request: 'chat', pm_launch_check: 'chat', pm_shots_take: 'chat',
  // Developer tools (pm/devtools/): AIs read strings and mocks (never raw webhook captures, which hold customer data), suggest wording (a reviewer approves) and draft mocks.
  pm_l10n_view: 'read', pm_l10n_history: 'read', pm_mock_view: 'read', pm_img_view: 'read', pm_img_run_get: 'read', pm_l10n_set: 'chat', pm_mock_save: 'chat',
  // Chat notes: team AIs read decisions and open items (never money or secrets); the Lead AI reviews and summarizes.
  pm_notes_list: 'read', pm_note_review: 'chat', pm_note_add: 'chat', pm_recap_write: 'chat',
});

/**
 * An AI's room capabilities: a disabled AI may only read; an AI the server runs for a phone (`cloud:*`) is chat only;
 * any other AI has them all. People are not limited by capabilities (their commands have their own role checks).
 */
export function aiCapabilities(member: Pick<Member, 'kind' | 'runtime' | 'disabled'>): Capability[] {
  if (member.kind !== 'ai') return [];
  if (member.disabled) return ['read'];
  if (member.runtime?.startsWith('cloud:')) return ['read', 'chat'];
  return [...AI_CAPABILITIES];
}

/**
 * Canonical JSON (RFC 8785 for the values action subjects allow: objects, strings, finite numbers, booleans): object
 * keys sorted by UTF-16 code units, no whitespace. The room server hashes this to bind an approval to one action.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new TypeError('Non-finite number'); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value as object).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  throw new TypeError(`Cannot canonicalize ${typeof value}`);
}
