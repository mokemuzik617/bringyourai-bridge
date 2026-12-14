/**
 * Developer tools (12-06 list, items 3-8): batch image optimization, localization workbench, webhook test inbox, API
 * mock server, client site backups with restore drills, and the consent banner manager. One file per tool in this
 * folder (types, limits, helpers, commands); this index spreads their commands into PM_COMMANDS (protocol.ts).
 *
 * Plans (FEATURE_PLAN): images and webhooks need Plus ('devops'), localization and mocks need Team ('team_tools'),
 * backups and consent banners need Agency ('agency_tools'). Every export stays free: a lapsed plan still gets its data out.
 */
import { DT_IMAGE_COMMANDS } from './images.js';
import { DT_L10N_COMMANDS } from './l10n.js';
import { DT_HOOK_COMMANDS } from './hooks.js';
import { DT_MOCK_COMMANDS } from './mocks.js';
import { DT_BACKUP_COMMANDS } from './backups.js';
import { DT_CONSENT_COMMANDS } from './consent.js';
export * from './images.js';
export * from './l10n.js';
export * from './hooks.js';
export * from './mocks.js';
export * from './backups.js';
export * from './consent.js';

export const DEVTOOLS_COMMANDS = /* @__PURE__ */ (() => [
  ...DT_IMAGE_COMMANDS, ...DT_L10N_COMMANDS, ...DT_HOOK_COMMANDS, ...DT_MOCK_COMMANDS, ...DT_BACKUP_COMMANDS, ...DT_CONSENT_COMMANDS,
] as const)();

/** Kill switches: images and webhooks follow DevOps, the rest the agency tools switch (the PM default). */
export const DEVTOOLS_COMMAND_FLAGS = ['pm_img_view', 'pm_img_preset_save', 'pm_img_preset_delete', 'pm_img_run_save', 'pm_img_run_pack', 'pm_img_run_get', 'pm_img_export',
  'pm_hooks_view', 'pm_hook_endpoint_save', 'pm_hook_endpoint_delete', 'pm_hook_clear', 'pm_hook_fixture_save', 'pm_hook_fixture_delete', 'pm_hook_replay', 'pm_hook_export'] as const;
/** The pm_updated areas these tools add. */
export const DEVTOOLS_AREAS = ['images', 'l10n', 'webhooks', 'mocks', 'backups', 'consent'] as const;
