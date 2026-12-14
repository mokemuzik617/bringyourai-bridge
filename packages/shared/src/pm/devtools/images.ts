/** Developer tools: batch image optimization (Plus). Types, limits and its commands; the runtime helpers are in images-kit.ts (spread into PM_COMMANDS by devtools/index.ts). */
import { z } from 'zod';
import { id, name, reqId } from './common.js';

// ---------- Batch image optimization (Plus) ----------
export const DT_MAX_IMAGE_PRESETS = 20;
/** Manifests a project keeps (newest first); older ones go, their packs stay in project files. */
export const DT_MAX_IMAGE_RUNS = 100;
/** Sources in one batch. */
export const DT_MAX_IMAGE_FILES = 200;
export const DT_MAX_IMAGE_WIDTHS = 12;
/** Pixels a source may have before it is refused (decoding more can take a phone's tab down). */
export const DT_IMAGE_MAX_PIXELS = 40_000_000;
/** A source file's size cap, before decoding. */
export const DT_IMAGE_MAX_SOURCE_BYTES = 100 * 1024 ** 2;
/** "Save to project files" offers packs up to this size (the room's upload cap); bigger packs only download. */
export const DT_IMAGE_MAX_SAVED_PACK_BYTES = 25 * 1024 ** 2;
/**
 * The JSON of one run's `files` the server keeps. A command travels in one 64 KB WebSocket frame; past this the browser
 * sends the per-picture totals without each variant (`trimmed`), and the full list stays in the pack's manifest.json.
 */
export const DT_MAX_IMAGE_MANIFEST_BYTES = 48 * 1024;
export const DT_IMAGE_FORMATS = ['webp', 'avif', 'jpeg'] as const;
export type DtImageFormat = (typeof DT_IMAGE_FORMATS)[number];
export type DtImageQuality = Record<DtImageFormat, number>;
export const DT_IMAGE_DEFAULT_QUALITY: Readonly<DtImageQuality> = { webp: 75, avif: 50, jpeg: 80 };
export const DT_IMAGE_DEFAULT_BACKGROUND = '#ffffff';
export const DT_IMAGE_DEFAULT_PATTERN = '{name}-{width}.{ext}';
export const DT_IMAGE_DEFAULT_WIDTHS = [480, 960, 1600];
export const DT_IMAGE_MIME: Readonly<Record<DtImageFormat, string>> = { webp: 'image/webp', avif: 'image/avif', jpeg: 'image/jpeg' };
export const DT_IMAGE_FORMAT_LABEL: Readonly<Record<DtImageFormat, string>> = { webp: 'WebP', avif: 'AVIF', jpeg: 'JPEG' };

/** A saved recipe for one site: every source becomes each width in each format, named by `pattern`. */
export interface DtImagePreset {
  id: number; name: string; site: string | null; widths: number[]; formats: DtImageFormat[];
  /** Encoder quality per format, 1-100. */
  quality: DtImageQuality;
  /** What transparent pixels become in a JPEG (#rrggbb). */
  background: string;
  /** `{name}`, `{width}` and `{ext}` fill in; the default is `{name}-{width}.{ext}`. */
  pattern: string; updatedAt: number;
}
/** One variant of one source. `skipped: 'larger'`: it came out no smaller than the source, so the pack holds the original instead. */
export interface DtImageOutput {
  file: string; format: DtImageFormat; width: number; height: number; bytes: number;
  skipped?: 'larger';
  /** The name the pattern gave, when another file in the batch already had it (this one got -2, -3...). */
  renamedFrom?: string;
}
export interface DtImageSource {
  source: string; sourceBytes: number; width: number; height: number;
  /** The original's name in the pack, when one or more variants kept it. */
  original?: string;
  /** Bytes this source put in the pack (kept variants, plus the original when it stands in). */
  bytesOut: number;
  outputs: DtImageOutput[];
}
/** One batch the browser ran, as the list shows it. */
export interface DtImageRunSummary {
  id: number; presetId: number | null; presetName: string; byId: string; sources: number; outputs: number;
  bytesIn: number; bytesOut: number; packFileId: string | null; trimmed: boolean; at: number;
}
/** One batch with its manifest (the pictures stay with the person, or in project files). */
export interface DtImageRun extends DtImageRunSummary { files: DtImageSource[] }
export interface DtImagesView { presets: DtImagePreset[]; runs: DtImageRunSummary[]; canEdit: boolean }

export type DtImageKind = 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'heic' | 'svg' | 'unknown';
export interface DtImageSniff { kind: DtImageKind; width?: number; height?: number; cmyk?: boolean }

// ---------- Commands ----------
export const DT_IMAGE_COMMANDS = /* @__PURE__ */ (() => {
  // Built inside so a bundle that leaves the commands out leaves these schemas out too.
  const quality = z.number().int().min(1).max(100);
  const fileName = z.string().min(1).max(200);
  const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  const imageOutput = z.object({ file: fileName, format: z.enum(DT_IMAGE_FORMATS), width: z.number().int().min(1).max(20_000), height: z.number().int().min(1).max(40_000),
    bytes, skipped: z.literal('larger').optional(), renamedFrom: fileName.optional() }).strict();
  const imageSource = z.object({ source: fileName, sourceBytes: bytes, width: z.number().int().min(1).max(40_000), height: z.number().int().min(1).max(40_000),
    original: fileName.optional(), bytesOut: bytes, outputs: z.array(imageOutput).max(DT_MAX_IMAGE_WIDTHS * DT_IMAGE_FORMATS.length) }).strict();
  return [
    // Images (Plus): presets and the manifests of batches the browser ran.
    z.object({ type: z.literal('pm_img_view'), reqId }),
    z.object({ type: z.literal('pm_img_preset_save'), reqId, id: id.optional(), name, site: z.string().trim().max(120).nullable().optional(),
      widths: z.array(z.number().int().min(16).max(8_000)).min(1).max(DT_MAX_IMAGE_WIDTHS), formats: z.array(z.enum(DT_IMAGE_FORMATS)).min(1).max(DT_IMAGE_FORMATS.length),
      quality: z.object({ webp: quality.optional(), avif: quality.optional(), jpeg: quality.optional() }).strict().optional(),
      background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), pattern: z.string().trim().max(120).optional() }),
    z.object({ type: z.literal('pm_img_preset_delete'), reqId, id }),
    z.object({ type: z.literal('pm_img_run_save'), reqId, presetId: id.nullable(), presetName: name, packFileId: z.string().max(128).nullable().optional(),
      trimmed: z.boolean().optional(), files: z.array(imageSource).min(1).max(DT_MAX_IMAGE_FILES) }),
    z.object({ type: z.literal('pm_img_run_pack'), reqId, id, packFileId: z.string().min(1).max(128) }),
    z.object({ type: z.literal('pm_img_run_get'), reqId, id }),
    z.object({ type: z.literal('pm_img_export'), reqId }),
  ] as const;
})();
