import type { FontId, TextAlign, TextBox, TextData, TextOutline, TextPreset } from './types';

export interface TextStyle {
  font: FontId;
  size: number;
  weight: number;
  color: string;
  align: TextAlign;
  width: number | null;
  box: TextBox | null;
  outline: TextOutline | null;
  shadow: boolean;
}

const BASE: TextStyle = { font: 'sans', size: 6, weight: 600, color: '#ffffff', align: 'center', width: null, box: null, outline: null, shadow: true };

export const PRESET_STYLES: Record<TextPreset, TextStyle> = {
  plain: BASE,
  title: { ...BASE, font: 'montserrat', size: 9, weight: 800 },
  caption: { ...BASE, size: 4.4, weight: 600, shadow: false, box: { color: '#000000', opacity: 0.62, pad: 0.32, radius: 0.18 } },
  lowerThird: { ...BASE, size: 5, weight: 700, align: 'left', shadow: false, box: { color: '#0c0d10', opacity: 0.78, pad: 0.45, radius: 0.06 } },
};

export const DEFAULT_BOX: TextBox = { color: '#000000', opacity: 0.6, pad: 0.35, radius: 0.2 };
export const DEFAULT_OUTLINE: TextOutline = { color: '#000000', width: 0.08 };

/** Everything needed to draw a spot, with preset fallbacks and the legacy scale folded in. */
export function styleOf(t: TextData): TextStyle {
  const d = PRESET_STYLES[t.preset] ?? BASE;
  const k = t.scale ?? 1;
  const width = t.width ?? d.width;
  return {
    font: t.font ?? d.font,
    size: (t.size ?? d.size) * k,
    weight: t.weight ?? d.weight,
    color: t.color ?? d.color,
    align: t.align ?? d.align,
    width: width == null ? null : width * k,
    box: t.box === undefined ? d.box : t.box,
    outline: t.outline === undefined ? d.outline : t.outline,
    shadow: t.shadow ?? d.shadow,
  };
}

export const MIN_SIZE = 1.5;
export const MAX_SIZE = 40;
export const MIN_WIDTH = 0.05;
