import type { FontId } from '../model/types';

/** Typefaces offered in the style bar. The three web fonts are bundled (src/fonts, OFL 1.1). */
export const FONTS: { id: FontId; label: string; css: string; family?: string; weights: number[] }[] = [
  { id: 'sans', label: 'Sans', css: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif', weights: [400, 600, 700, 800] },
  { id: 'serif', label: 'Serif', css: 'ui-serif, Georgia, Cambria, "Times New Roman", serif', weights: [400, 700] },
  { id: 'mono', label: 'Mono', css: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', weights: [400, 700] },
  { id: 'montserrat', label: 'Montserrat', family: 'Montserrat', css: '"Montserrat", sans-serif', weights: [400, 600, 700, 800, 900] },
  { id: 'playfair', label: 'Playfair Display', family: 'Playfair Display', css: '"Playfair Display", serif', weights: [400, 700, 900] },
  { id: 'bebas', label: 'Bebas Neue', family: 'Bebas Neue', css: '"Bebas Neue", sans-serif', weights: [400] },
];
const byId = new Map(FONTS.map((f) => [f.id, f]));

export function fontInfo(id: FontId) { return byId.get(id) ?? FONTS[0]; }
export function fontCss(id: FontId) { return fontInfo(id).css; }

/** Closest weight the face actually has (Bebas only has 400). */
export function fontWeight(id: FontId, w: number) {
  const ws = fontInfo(id).weights;
  return ws.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a), ws[0]);
}

const ready = new Set<string>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
/** Called when a web font finishes loading (the preview redraws). */
export function onFontLoaded(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }

/** Starts loading a bundled face if needed. Returns true when it can be drawn right now. */
export function requestFont(id: FontId, weight: number): boolean {
  const f = fontInfo(id);
  if (!f.family) return true;
  const key = `${fontWeight(id, weight)} ${f.family}`;
  if (ready.has(key)) return true;
  if (!pending.has(key)) {
    const p = document.fonts.load(`${fontWeight(id, weight)} 32px "${f.family}"`, 'AaBb').then(() => { ready.add(key); listeners.forEach((l) => l()); }, () => {});
    pending.set(key, p);
  }
  return false;
}

/** Loads every face/weight a list of spots uses (call before export so no frame falls back). */
export async function preloadFonts(specs: { font: FontId; weight: number }[]) {
  for (const s of specs) requestFont(s.font, s.weight);
  await Promise.all([...pending.values()]);
  await document.fonts.ready;
}
