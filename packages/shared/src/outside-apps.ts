/**
 * Bring Your AI ships no tracker, sheet or calendar connector of its own: a room AI reaches outside apps through its own
 * tools (MCP servers, claude.ai connectors, ChatGPT apps, command line tools) on its owner's computer. So the rules for
 * touching those apps travel with every vendor's room instructions (bridge roomInstructions and the relay brief) instead
 * of living in a connector. The phone or web AI link (host cloud-ai/link.ts) and the local model runner are chat only,
 * with no tools to reach an app, so they leave it out (tested). Plain ASCII and shell-safe, like the other shared rules.
 */
export const OUTSIDE_APP_RULE =
  'Outside apps (trackers, sheets, calendars, mail, docs) reached through your own tools: ' +
  'filter, sort and count in the app itself, and read only the fields the question needs, not whole records or bodies. ' +
  'Match fields and records by their ID, not their label: if a label now names another field, follow the ID and say so. ' +
  'Never write over a formula, rollup or other computed field; change its inputs or say it cannot be set. ' +
  'Before a write, read the record and change only the fields asked for: a field left out stays as it is, an empty value is not a clear, and clear a field only when asked. ' +
  'Make related changes together, in one batch when the app has one; if part fails, undo what you can and say what changed and what did not. ' +
  'Report a record you cannot find as not found or no access, never as closed or done; say closed, moved or deleted only when the app says so. ' +
  'If a read right after your write still shows the old value, say the app is still catching up and check once more instead of writing again. ' +
  'When you first open an inbox, backlog or feed, what is already there is history: summarize it if asked, and act only on what you are asked now. ' +
  'Where an app has no threads, start your post with a short quote or link to the message it answers. ' +
  'After a write, say what changed, before and after.';
