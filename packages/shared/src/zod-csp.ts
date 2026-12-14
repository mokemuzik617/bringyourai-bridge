import { config } from 'zod';

/*
 * In the browser: the site's CSP has no 'unsafe-eval', and each zod object schema probes for eval with
 * `new Function('')` when it is built. The CSP blocks the probe and the browser logs a violation on every page that
 * loads the schemas. Telling zod up front that eval is off skips the probe; it then parses without compiling, as it
 * did after the failed probe. Runs before any schema is built: index.ts imports this module first. Node keeps the
 * compiled parsers.
 */
if (typeof (globalThis as { document?: unknown }).document !== 'undefined') config({ jitless: true });
