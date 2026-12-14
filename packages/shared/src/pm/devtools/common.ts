/** Shared zod pieces for the developer tools' commands. */
import { z } from 'zod';
export const reqId = /* @__PURE__ */ (() => z.string())();
export const id = /* @__PURE__ */ (() => z.number().int().positive())();
export const name = /* @__PURE__ */ (() => z.string().trim().min(1).max(120))();
export const note = /* @__PURE__ */ (() => z.string().trim().max(500))();
