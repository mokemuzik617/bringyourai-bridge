import type { PlanId } from './plans.js';

/**
 * Themes. A look is built in layers: mode (light/dark/system, kept on the profile as `theme`), a preset palette, the
 * person's own tweaks, an optional room tablecloth, and finally a contrast guard that nudges any color that would
 * fall below WCAG AA. Everything here is plain data plus pure functions, so the server validates exactly what the
 * browser renders, and tests can check every preset.
 */

export const PRESET_IDS = ['porcelain', 'graphite', 'inkpaper', 'linen', 'fjord', 'orchard', 'candlelight', 'observatory', 'contrast'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export type ThemeMode = 'light' | 'dark';
/** Which plan first unlocks a feature. Team counts as Pro. Accessibility features are always 'free'. */
export type ThemeTier = 'free' | 'plus' | 'pro';

export interface Palette {
  paper: string; surface: string; surface2: string; ink: string; ink2: string; ink3: string; line: string;
  /** Actions and links. */ accent: string;
  /** Marks anything an AI did. */ ai: string;
  /** Code block background (code text stays light on it in both modes). */ code: string;
}
export interface Preset { id: PresetId; name: string; blurb: string; tier: ThemeTier; highContrast?: true; light: Palette; dark: Palette }

export const PRESETS: Record<PresetId, Preset> = {
  porcelain: { id: 'porcelain', name: 'Porcelain', tier: 'free', blurb: 'The original. Cool porcelain, cobalt, saffron.',
    light: { paper: '#f4f5f7', surface: '#ffffff', surface2: '#f7f8fa', ink: '#14171f', ink2: '#4b5262', ink3: '#626b7d', line: '#e4e7ec', accent: '#3148d6', ai: '#e8a600', code: '#1b1f2a' },
    dark: { paper: '#0a1328', surface: '#101c3a', surface2: '#16244a', ink: '#e8ecfa', ink2: '#bcc6e6', ink3: '#a5b2cc', line: '#253a68', accent: '#7fa0ff', ai: '#f5c04a', code: '#0b0d13' } },
  graphite: { id: 'graphite', name: 'Graphite', tier: 'free', blurb: 'Monochrome and quiet. Ink-black actions, signal orange for AIs.',
    light: { paper: '#e9eaec', surface: '#fdfdfd', surface2: '#f3f4f5', ink: '#121314', ink2: '#45484d', ink3: '#5c6066', line: '#d6d8db', accent: '#1f2328', ai: '#e5531a', code: '#16181b' },
    dark: { paper: '#0e0f10', surface: '#17181a', surface2: '#1d1f22', ink: '#ececed', ink2: '#b4b7bb', ink3: '#979ba1', line: '#2a2c30', accent: '#e8e9eb', ai: '#ff7a45', code: '#08090a' } },
  inkpaper: { id: 'inkpaper', name: 'Ink & Paper', tier: 'free', blurb: 'Pure white, pure black, a red pencil for AIs.',
    light: { paper: '#ffffff', surface: '#ffffff', surface2: '#f6f6f6', ink: '#000000', ink2: '#383838', ink3: '#575757', line: '#e0e0e0', accent: '#000000', ai: '#d4380d', code: '#111111' },
    dark: { paper: '#000000', surface: '#0b0b0b', surface2: '#141414', ink: '#ffffff', ink2: '#cacaca', ink3: '#a3a3a3', line: '#2a2a2a', accent: '#ffffff', ai: '#ff8a5c', code: '#050505' } },
  linen: { id: 'linen', name: 'Linen', tier: 'plus', blurb: 'Warm undyed linen and deep ink-blue, like good stationery.',
    light: { paper: '#efebe4', surface: '#fbf9f5', surface2: '#f4f0e9', ink: '#221d17', ink2: '#554c40', ink3: '#6a6054', line: '#ddd5c8', accent: '#2d4f8a', ai: '#b7791f', code: '#24201b' },
    dark: { paper: '#16130f', surface: '#1f1b16', surface2: '#26211b', ink: '#efe8dc', ink2: '#c4b9a8', ink3: '#a69a88', line: '#352e26', accent: '#9db8ec', ai: '#e0a94e', code: '#0f0d0a' } },
  fjord: { id: 'fjord', name: 'Fjord', tier: 'plus', blurb: 'Slate water and deep teal, with a coral buoy for AIs.',
    light: { paper: '#e8eff0', surface: '#fbfdfd', surface2: '#f1f6f6', ink: '#10211f', ink2: '#3e5452', ink3: '#556a67', line: '#cfdcdc', accent: '#0f6e68', ai: '#d4613e', code: '#122321' },
    dark: { paper: '#0b1516', surface: '#122021', surface2: '#172829', ink: '#e2efee', ink2: '#a9bebc', ink3: '#8ca2a0', line: '#223536', accent: '#56c9bd', ai: '#f08a64', code: '#071011' } },
  orchard: { id: 'orchard', name: 'Orchard', tier: 'plus', blurb: 'Leaf green and soft sage, with plum for AIs.',
    light: { paper: '#ecefe8', surface: '#fcfdfa', surface2: '#f3f6ef', ink: '#182016', ink2: '#485244', ink3: '#5c6659', line: '#d6ddd0', accent: '#2f6b45', ai: '#9b4d8a', code: '#1a2118' },
    dark: { paper: '#10140f', surface: '#181e16', surface2: '#1e251c', ink: '#e7eee3', ink2: '#b2bdad', ink3: '#95a090', line: '#2a3327', accent: '#7cc994', ai: '#d89acb', code: '#0a0d09' } },
  candlelight: { id: 'candlelight', name: 'Candlelight', tier: 'plus', blurb: 'Dinner after dark. Wine and rose, with amber for AIs.',
    light: { paper: '#f0e9ea', surface: '#fdf9f9', surface2: '#f6eff0', ink: '#241619', ink2: '#5a4448', ink3: '#6e585c', line: '#e0d3d5', accent: '#8c2f47', ai: '#c27a12', code: '#24171a' },
    dark: { paper: '#140e10', surface: '#1d1518', surface2: '#251b1f', ink: '#f2e6e8', ink2: '#c9b5b9', ink3: '#a89397', line: '#36282c', accent: '#f09ab0', ai: '#f2b45c', code: '#0c0809' } },
  observatory: { id: 'observatory', name: 'Observatory', tier: 'plus', blurb: 'Deep night sky and violet, with aurora teal for AIs.',
    light: { paper: '#e9ecf4', surface: '#fcfdff', surface2: '#f2f4fa', ink: '#0f1530', ink2: '#414a6b', ink3: '#565f7f', line: '#d3d8e6', accent: '#4b3fc4', ai: '#0e9384', code: '#111735' },
    dark: { paper: '#0e1326', surface: '#0e1326', surface2: '#141a31', ink: '#e6e9f7', ink2: '#b9c2e3', ink3: '#a2afc5', line: '#2c3652', accent: '#a49bff', ai: '#5ee0c4', code: '#0a1020' } },
  contrast: { id: 'contrast', name: 'High Contrast', tier: 'free', highContrast: true, blurb: 'Maximum legibility: solid lines, thicker borders. Free forever.',
    light: { paper: '#ffffff', surface: '#ffffff', surface2: '#ffffff', ink: '#000000', ink2: '#000000', ink3: '#1f1f1f', line: '#000000', accent: '#0030b8', ai: '#8a4b00', code: '#000000' },
    dark: { paper: '#000000', surface: '#000000', surface2: '#000000', ink: '#ffffff', ink2: '#ffffff', ink3: '#e6e6e6', line: '#ffffff', accent: '#ffd400', ai: '#5cd0ff', code: '#000000' } },
};

/** Curated accents. Free accounts get the free ones; any other color needs Plus. */
export const ACCENT_SWATCHES: readonly { name: string; hex: string; tier: ThemeTier }[] = [
  { name: 'Cobalt', hex: '#3148d6', tier: 'free' }, { name: 'Teal', hex: '#0f6e68', tier: 'free' }, { name: 'Forest', hex: '#2f6b45', tier: 'free' },
  { name: 'Wine', hex: '#a3243c', tier: 'free' }, { name: 'Violet', hex: '#6a3fc4', tier: 'free' },
  { name: 'Ocean', hex: '#0b6fa8', tier: 'plus' }, { name: 'Plum', hex: '#9b2f7a', tier: 'plus' }, { name: 'Tomato', hex: '#c9362b', tier: 'plus' },
  { name: 'Ochre', hex: '#a86500', tier: 'plus' }, { name: 'Olive', hex: '#5f6f1a', tier: 'plus' }, { name: 'Slate', hex: '#3d4f66', tier: 'plus' },
];
export const AI_SWATCHES: readonly { name: string; hex: string }[] = [
  { name: 'Saffron', hex: '#e8a600' }, { name: 'Coral', hex: '#e0603a' }, { name: 'Rose', hex: '#d0486e' },
  { name: 'Aurora', hex: '#0e9384' }, { name: 'Sky', hex: '#2b8fd6' }, { name: 'Lilac', hex: '#9a6bd6' },
];

export const FONT_IDS = ['signature', 'native', 'legible', 'editorial', 'technical'] as const;
export type FontId = (typeof FONT_IDS)[number];
export const FONTS: Record<FontId, { name: string; detail: string; tier: ThemeTier }> = {
  signature: { name: 'Signature', detail: 'Geist, clean and neutral', tier: 'free' },
  native: { name: 'Native', detail: 'your device font', tier: 'free' },
  legible: { name: 'Hyperlegible', detail: 'Atkinson, made for low vision', tier: 'free' },
  editorial: { name: 'Editorial', detail: 'Newsreader + Inter', tier: 'plus' },
  technical: { name: 'Technical', detail: 'JetBrains Mono + Plex', tier: 'plus' },
};
export const DENSITIES = ['compact', 'cozy', 'roomy'] as const;
export const SHAPES = ['sharp', 'soft', 'round'] as const;
export const CHAT_STYLES = ['cards', 'bubbles', 'lines'] as const;
export const BACKDROPS = ['plain', 'dots', 'weave', 'grain', 'wash'] as const;
export const MOTIONS = ['system', 'reduced'] as const;
export type Density = (typeof DENSITIES)[number];
export type Shape = (typeof SHAPES)[number];
export type ChatStyle = (typeof CHAT_STYLES)[number];
export type Backdrop = (typeof BACKDROPS)[number];
export type Motion = (typeof MOTIONS)[number];
export const TEXT_SIZE_MIN = 85, TEXT_SIZE_MAX = 130, TEXT_SIZE_STEP = 5;
export const SAVED_LOOKS_MAX = 5;
export const SAVED_LOOK_NAME_MAX = 30;

/** The visual part of an appearance: what a share code carries and a saved look stores. */
export interface Look {
  preset: PresetId; accent: string | null; ai: string | null; font: FontId; size: number;
  density: Density; shape: Shape; chat: ChatStyle; backdrop: Backdrop;
}
export interface SavedLook { name: string; code: string }
export interface Appearance extends Look { motion: Motion; roomThemes: boolean; saved: SavedLook[] }
/** A room owner's dressing for one room: its accent (from a preset or a color) and backdrop. */
export interface Tablecloth { preset: PresetId; accent: string | null; backdrop: Backdrop }

export const DEFAULT_LOOK: Look = { preset: 'porcelain', accent: null, ai: null, font: 'signature', size: 100, density: 'cozy', shape: 'soft', chat: 'cards', backdrop: 'plain' };
export const DEFAULT_APPEARANCE: Appearance = { ...DEFAULT_LOOK, motion: 'system', roomThemes: true, saved: [] };

// ---------------------------------------------------------------------------
// Validation. Strict: unknown keys, wrong types and out-of-range values are rejected, never coerced.

const HEX = /^#[0-9a-f]{6}$/;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
export const isPresetId = (v: unknown): v is PresetId => oneOf(PRESET_IDS, v);
const hexOrNull = (v: unknown, key: string): string | null => {
  if (v === null) return null;
  if (typeof v !== 'string' || !HEX.test(v.toLowerCase())) throw new AppearanceError(`${key} must be a #rrggbb color or null`);
  return v.toLowerCase();
};
export class AppearanceError extends Error {}

const LOOK_KEYS = ['preset', 'accent', 'ai', 'font', 'size', 'density', 'shape', 'chat', 'backdrop'] as const;
function parseLookFields(input: Record<string, unknown>): Look {
  if (!isPresetId(input.preset)) throw new AppearanceError('Unknown preset');
  if (!oneOf(FONT_IDS, input.font)) throw new AppearanceError('Unknown font');
  const size = input.size;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < TEXT_SIZE_MIN || size > TEXT_SIZE_MAX || size % TEXT_SIZE_STEP !== 0) throw new AppearanceError('Text size is out of range');
  if (!oneOf(DENSITIES, input.density)) throw new AppearanceError('Unknown density');
  if (!oneOf(SHAPES, input.shape)) throw new AppearanceError('Unknown corner style');
  if (!oneOf(CHAT_STYLES, input.chat)) throw new AppearanceError('Unknown chat style');
  if (!oneOf(BACKDROPS, input.backdrop)) throw new AppearanceError('Unknown backdrop');
  return { preset: input.preset, accent: hexOrNull(input.accent, 'accent'), ai: hexOrNull(input.ai, 'ai'), font: input.font, size, density: input.density, shape: input.shape, chat: input.chat, backdrop: input.backdrop };
}

/** Parses a full appearance object, as the browser sends it. Throws AppearanceError on anything malformed. */
export function parseAppearance(value: unknown): Appearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppearanceError('Appearance must be an object');
  const input = value as Record<string, unknown>;
  for (const k of Object.keys(input)) if (!(LOOK_KEYS as readonly string[]).includes(k) && k !== 'motion' && k !== 'roomThemes' && k !== 'saved') throw new AppearanceError(`Unknown appearance field ${k}`);
  const look = parseLookFields(input);
  if (!oneOf(MOTIONS, input.motion)) throw new AppearanceError('Unknown motion setting');
  if (typeof input.roomThemes !== 'boolean') throw new AppearanceError('roomThemes must be a boolean');
  if (!Array.isArray(input.saved) || input.saved.length > SAVED_LOOKS_MAX) throw new AppearanceError(`At most ${SAVED_LOOKS_MAX} saved looks`);
  const saved = input.saved.map((s: unknown): SavedLook => {
    const r = s as Record<string, unknown> | null;
    if (!r || typeof r !== 'object' || Object.keys(r).some(k => k !== 'name' && k !== 'code')) throw new AppearanceError('Invalid saved look');
    const name = typeof r.name === 'string' ? r.name.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > SAVED_LOOK_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) throw new AppearanceError(`Saved look names are 1 to ${SAVED_LOOK_NAME_MAX} characters`);
    if (typeof r.code !== 'string' || !decodeLook(r.code)) throw new AppearanceError('Invalid saved look code');
    return { name, code: r.code };
  });
  return { ...look, motion: input.motion, roomThemes: input.roomThemes, saved };
}

/** Lenient read of a stored appearance: anything unreadable falls back to the default, never throws. */
export function readAppearance(value: unknown): Appearance {
  try { return parseAppearance(typeof value === 'string' ? JSON.parse(value) : value); } catch { return { ...DEFAULT_APPEARANCE, saved: [] }; }
}

export function parseTablecloth(value: unknown): Tablecloth | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppearanceError('Project color must be an object or null');
  const input = value as Record<string, unknown>;
  for (const k of Object.keys(input)) if (k !== 'preset' && k !== 'accent' && k !== 'backdrop') throw new AppearanceError(`Unknown project color field ${k}`);
  if (!isPresetId(input.preset) || input.preset === 'contrast') throw new AppearanceError('Unknown preset');
  if (!oneOf(BACKDROPS, input.backdrop)) throw new AppearanceError('Unknown backdrop');
  return { preset: input.preset, accent: hexOrNull(input.accent, 'accent'), backdrop: input.backdrop };
}
export function readTablecloth(value: unknown): Tablecloth | null {
  try { return parseTablecloth(typeof value === 'string' ? JSON.parse(value) : value ?? null); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Share codes: plain dotted data, e.g. BYAI1.fjord.0f6e68.-.signature.cozy.soft.cards.dots.100. Never CSS or URLs.

const CODE_PREFIX = 'BYAI1';
export function encodeLook(l: Look): string {
  return [CODE_PREFIX, l.preset, l.accent ? l.accent.slice(1) : '-', l.ai ? l.ai.slice(1) : '-', l.font, l.density, l.shape, l.chat, l.backdrop, String(l.size)].join('.');
}
export function decodeLook(code: unknown): Look | null {
  if (typeof code !== 'string' || code.length > 120) return null;
  const p = code.trim().split('.');
  if (p.length !== 10 || p[0]!.toUpperCase() !== CODE_PREFIX) return null;
  const color = (s: string) => s === '-' ? null : `#${s.toLowerCase()}`;
  try {
    return parseLookFields({ preset: p[1], accent: color(p[2]!), ai: color(p[3]!), font: p[4], density: p[5], shape: p[6], chat: p[7], backdrop: p[8], size: /^\d{2,3}$/.test(p[9]!) ? Number(p[9]) : NaN });
  } catch { return null; }
}
export const lookOf = (a: Look): Look => ({ preset: a.preset, accent: a.accent, ai: a.ai, font: a.font, size: a.size, density: a.density, shape: a.shape, chat: a.chat, backdrop: a.backdrop });

// ---------------------------------------------------------------------------
// Plans. Accessibility (mode, text size, density, corners, chat style, motion, High Contrast, Hyperlegible) is never gated.

const RANK: Record<ThemeTier, number> = { free: 0, plus: 1, pro: 2 };
/** Every paid plan has every look (premium looks and project colors are part of Plus). */
export const planTier = (plan: PlanId | null | undefined): ThemeTier => plan === 'plus' || plan === 'pro' || plan === 'team' || plan === 'agency' ? 'pro' : 'free';
export const tierAllows = (plan: PlanId | null | undefined, need: ThemeTier) => RANK[planTier(plan)] >= RANK[need];
export const isFreeAccent = (hex: string | null) => hex === null || ACCENT_SWATCHES.some(s => s.tier === 'free' && s.hex === hex);

export type GatedField = 'preset' | 'accent' | 'ai' | 'font' | 'backdrop' | 'saved';
export interface ThemeNeed { field: GatedField; tier: ThemeTier; label: string }
/** Every paid feature an appearance uses, with the plan that unlocks it. */
export function appearanceNeeds(a: Look & { saved?: SavedLook[] }): ThemeNeed[] {
  const needs: ThemeNeed[] = [];
  const p = PRESETS[a.preset];
  if (p.tier !== 'free') needs.push({ field: 'preset', tier: p.tier, label: `the ${p.name} preset` });
  if (!isFreeAccent(a.accent)) needs.push({ field: 'accent', tier: 'plus', label: 'that accent color' });
  if (a.ai !== null) needs.push({ field: 'ai', tier: 'plus', label: 'a custom AI color' });
  if (FONTS[a.font].tier !== 'free') needs.push({ field: 'font', tier: FONTS[a.font].tier, label: `${FONTS[a.font].name} type` });
  if (a.backdrop !== 'plain') needs.push({ field: 'backdrop', tier: 'plus', label: 'a backdrop' });
  if (a.saved && a.saved.length > 0) needs.push({ field: 'saved', tier: 'pro', label: 'saved looks' });
  return needs;
}
const sameField = (a: Appearance, b: Appearance, f: GatedField) => f === 'saved' ? JSON.stringify(a.saved) === JSON.stringify(b.saved) : a[f] === b[f];
/**
 * What a save would add beyond the plan. A field the account already had stored is kept (a lapsed plan never
 * forces a change), so only new paid choices are refused.
 */
export function unaffordable(next: Appearance, stored: Appearance, plan: PlanId | null | undefined): ThemeNeed[] {
  return appearanceNeeds(next).filter(n => !tierAllows(plan, n.tier) && !sameField(next, stored, n.field));
}
/** What actually renders on a plan: paid choices the plan does not cover fall back to the nearest free option. */
export function effectiveLook(a: Look, plan: PlanId | null | undefined): Look {
  const out = lookOf(a);
  for (const n of appearanceNeeds(a)) {
    if (tierAllows(plan, n.tier)) continue;
    if (n.field === 'preset') out.preset = 'porcelain';
    else if (n.field === 'accent') out.accent = null;
    else if (n.field === 'ai') out.ai = null;
    else if (n.field === 'font') out.font = 'signature';
    else if (n.field === 'backdrop') out.backdrop = 'plain';
  }
  return out;
}
/** Tablecloths are set by project owners on any paid plan; members on any plan see them. */
export const TABLECLOTH_TIER: ThemeTier = 'pro';

// ---------------------------------------------------------------------------
// Color maths: WCAG contrast, and a lightness nudge in OKLCH that keeps the hue while fixing contrast.

const hexRgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
const rgbHex = (c: readonly number[]) => '#' + c.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
const toLin = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const fromLin = (c: number) => c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
export function luminance(hex: string): number { const [r, g, b] = hexRgb(hex).map(toLin) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
export function contrast(a: string, b: string): number { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
export function mix(a: string, b: string, t: number): string { const A = hexRgb(a), B = hexRgb(b); return rgbHex(A.map((v, i) => v * (1 - t) + B[i]! * t)); }

function toOklch(hex: string): [number, number, number] {
  const [r, g, b] = hexRgb(hex).map(toLin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}
function fromOklch([L, C, H]: [number, number, number]): string {
  const A = C * Math.cos(H), B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return rgbHex([4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(fromLin));
}
export const hueDegrees = (hex: string) => ((toOklch(hex)[2] * 180) / Math.PI + 360) % 360;
export const chroma = (hex: string) => toOklch(hex)[1];

/** Moves `fg` away from `bg` in OKLCH lightness (hue kept) until the pair reaches `target`. */
export function ensureContrast(fg: string, bg: string, target: number): { color: string; adjusted: boolean } {
  if (contrast(fg, bg) >= target) return { color: fg, adjusted: false };
  const darkBg = luminance(bg) < 0.18;
  const [L, C, H] = toOklch(fg);
  let color = fg;
  for (let i = 1; i <= 100; i++) {
    const nl = Math.min(1, Math.max(0, L + (darkBg ? 0.01 : -0.01) * i));
    // Chroma eases off near black and white so the color stays inside sRGB instead of clipping to a different hue.
    color = fromOklch([nl, C * Math.min(1, (1 - Math.abs(nl - 0.55) / 0.55) * 1.6), H]);
    if (contrast(color, bg) >= target || nl === 0 || nl === 1) break;
  }
  if (contrast(color, bg) < target) color = darkBg ? '#ffffff' : '#000000';
  return { color, adjusted: true };
}

// ---------------------------------------------------------------------------
// Resolution: a look plus a mode becomes the CSS custom properties the stylesheet reads.

/** Minimum contrast for the AI color as a mark next to its "AI" label. */
export const AI_MARK_MIN = 2;

export interface ResolvedTheme {
  /** Custom property name (without --) to value. Names match style.css; `cobalt` is the accent, `saffron` the AI color. */
  vars: Record<string, string>;
  /** True when the guard had to change a color the person picked. */
  accentAdjusted: boolean; aiAdjusted: boolean;
  /** The AI color is too close to the accent to tell an AI's message from a button. */
  aiClashes: boolean;
  highContrast: boolean;
}

export function resolveTheme(look: Pick<Look, 'preset' | 'accent' | 'ai'>, mode: ThemeMode): ResolvedTheme {
  const preset = PRESETS[look.preset];
  const p = preset[mode];
  const dark = mode === 'dark';
  const hc = preset.highContrast === true;
  const ink3 = ensureContrast(p.ink3, p.surface2, 4.5).color;
  // Links sit on both surfaces, so the accent has to clear whichever of the two is closer to it.
  const accentFix1 = ensureContrast(look.accent ?? p.accent, p.surface2, 4.5);
  const accentFix2 = ensureContrast(accentFix1.color, p.surface, 4.5);
  const accentFix = { adjusted: accentFix1.adjusted || accentFix2.adjusted };
  let accent = accentFix2.color;
  // Labels take the surface's opposite: dark labels on the light accents of dark themes, white on the dark accents of
  // light ones. Pushing the accent away from its label then also pushes it away from the surface.
  const accentInk = luminance(p.surface) < 0.18 ? '#0d1020' : '#ffffff';
  // A mid-tone accent can clear the surface yet still be too close to either label color: push it a little further
  // (away from the label, which is also away from the surface) until a button label reads too.
  const labelFix = ensureContrast(accent, accentInk, 4.5);
  if (labelFix.adjusted) { accent = labelFix.color; accentFix.adjusted = true; }
  const accentSoft = hc ? p.surface : mix(p.surface, accent, dark ? 0.2 : 0.11);
  const selectionFix = ensureContrast(accent, accentSoft, 4.5);
  if (selectionFix.adjusted) { accent = selectionFix.color; accentFix.adjusted = true; }
  // The AI color is a rail and a tag background, always paired with the "AI" label, so it needs to be visible (2:1),
  // not legible; where it is used as text, `saffron-text` is held to 4.5:1.
  const aiFix = ensureContrast(look.ai ?? p.ai, p.surface, AI_MARK_MIN);
  const ai = aiFix.color;
  const aiSoft = hc ? p.surface : mix(p.surface, ai, dark ? 0.16 : 0.14);
  const aiText = ensureContrast(ensureContrast(ai, p.surface2, 4.5).color, aiSoft, 4.5).color;
  const hueGap = Math.abs(hueDegrees(ai) - hueDegrees(accent));
  const aiClashes = Math.min(hueGap, 360 - hueGap) < 25 && chroma(accent) > 0.05 && chroma(ai) > 0.05;
  const snippetBg = hc ? p.surface : mix(p.surface, p.ink, dark ? 0.06 : 0.045);
  const vars: Record<string, string> = {
    paper: p.paper, surface: p.surface, 'surface-2': p.surface2, ink: p.ink, 'ink-2': p.ink2, 'ink-3': ink3,
    line: p.line, 'line-strong': hc ? p.line : mix(p.line, p.ink, 0.16),
    cobalt: accent, 'cobalt-ink': accentInk, 'cobalt-soft': accentSoft, focus: accent,
    saffron: ai, 'saffron-ink': contrast('#ffffff', ai) >= contrast('#1a1305', ai) ? '#ffffff' : '#1a1305',
    'saffron-soft': aiSoft, 'saffron-text': aiText,
    'code-bg': p.code,
    'snippet-bg': snippetBg, 'snippet-line': hc ? p.line : mix(snippetBg, p.ink, 0.1), 'snippet-ink': ensureContrast(mix(accent, p.ink, 0.35), snippetBg, 4.5).color,
  };
  return { vars, accentAdjusted: accentFix.adjusted && look.accent !== null, aiAdjusted: aiFix.adjusted && look.ai !== null, aiClashes, highContrast: hc };
}
