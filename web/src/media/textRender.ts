import { styleOf, type TextStyle } from '../model/textStyle';
import { type Clip, type TextData, clipEnd, fadeAt } from '../model/types';
import { fontCss, fontWeight, requestFont } from './fonts';

/**
 * One text renderer for the live preview, the on-screen spot boxes and the export, so a spot lands on
 * the same pixels everywhere. Sizes are % of the frame height and positions are normalised (0..1), so
 * they survive any output size.
 */
export const LINE_HEIGHT = 1.18;
export const AUTO_WRAP = 0.84; // auto-width spots wrap at 84 % of the frame width

export interface TextLayout {
  /** Box size in frame px (text + padding); drawing is centred on (0, 0). */
  w: number;
  h: number;
  contentW: number;
  pad: number;
  /** Font size in frame px. */
  px: number;
  font: string;
  style: TextStyle;
  draw(ctx: CanvasRenderingContext2D): void;
}
export interface TextPlacement { x: number; y: number; rotation: number }

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/ +/)) {
      const test = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(test).width > maxWidth) { out.push(line); line = word; } else line = test;
    }
    out.push(line);
  }
  return out;
}

/**
 * Layouts are cached by everything that affects them (not position or angle), so dragging or rotating a
 * spot re-measures nothing: each frame is just a translate/rotate and the cached glyph drawing.
 */
const layoutCache = new Map<string, TextLayout>();
export function layoutText(ctx: CanvasRenderingContext2D, W: number, H: number, text: TextData): TextLayout {
  const style = styleOf(text);
  const key = `${W}x${H}|${text.content}|${JSON.stringify(style)}`;
  const hit = layoutCache.get(key);
  if (hit && requestFont(style.font, style.weight)) return hit;
  const l = buildLayout(ctx, W, H, text, style);
  if (requestFont(style.font, style.weight)) { // don't cache fallback-font metrics
    if (layoutCache.size > 200) layoutCache.delete(layoutCache.keys().next().value!);
    layoutCache.set(key, l);
  }
  return l;
}

function buildLayout(ctx: CanvasRenderingContext2D, W: number, H: number, text: TextData, style: TextStyle): TextLayout {
  const px = (style.size * H) / 100;
  const weight = fontWeight(style.font, style.weight);
  requestFont(style.font, weight);
  const font = `${weight} ${px}px ${fontCss(style.font)}`;
  ctx.font = font;
  const wrapW = style.width != null ? style.width * W : AUTO_WRAP * W;
  const lines = wrap(ctx, text.content, wrapW);
  const widths = lines.map((l) => ctx.measureText(l).width);
  const contentW = style.width != null ? wrapW : Math.max(px * 0.6, ...widths);
  const lh = px * LINE_HEIGHT;
  const contentH = lines.length * lh;
  const pad = style.box ? style.box.pad * px : 0;
  const w = contentW + pad * 2;
  const h = contentH + pad * 2;
  return {
    w, h, contentW, pad, px, font, style,
    draw(c) {
      if (style.box && style.box.opacity > 0) {
        c.save();
        c.globalAlpha *= style.box.opacity;
        c.fillStyle = style.box.color;
        c.beginPath();
        c.roundRect(-w / 2, -h / 2, w, h, Math.min(style.box.radius * px, h / 2, w / 2));
        c.fill();
        c.restore();
      }
      c.font = font;
      c.textAlign = style.align;
      c.textBaseline = 'middle';
      const x = style.align === 'left' ? -contentW / 2 : style.align === 'right' ? contentW / 2 : 0;
      const shadow = () => {
        c.shadowColor = 'rgba(0,0,0,0.6)';
        c.shadowBlur = 0.28 * px;
        c.shadowOffsetY = 0.05 * px;
      };
      const noShadow = () => { c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetY = 0; };
      lines.forEach((l, i) => {
        const y = -contentH / 2 + lh * (i + 0.5);
        if (style.outline && style.outline.width > 0) {
          if (style.shadow) shadow();
          c.lineJoin = 'round';
          c.lineWidth = style.outline.width * px * 2; // half of the stroke sits under the fill
          c.strokeStyle = style.outline.color;
          c.strokeText(l, x, y);
          noShadow();
        } else if (style.shadow) shadow();
        c.fillStyle = style.color;
        c.fillText(l, x, y);
        noShadow();
      });
    },
  };
}

/** Where a starting style sits before anyone moves it. */
export function defaultSpot(W: number, H: number, preset: TextData['preset'], l: TextLayout) {
  if (preset === 'lowerThird') return { x: (0.06 * W + l.w / 2) / W, y: (0.86 * H - l.h / 2) / H };
  if (preset === 'caption') return { x: 0.5, y: (0.92 * H - l.h / 2) / H };
  return { x: 0.5, y: 0.5 };
}

/** Free placement: only the centre is kept inside the frame, so a spot can't get lost. */
export function placementOf(text: TextData, l: TextLayout, W: number, H: number): TextPlacement {
  const d = defaultSpot(W, H, text.preset, l);
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return { x: c(text.x ?? d.x), y: c(text.y ?? d.y), rotation: text.rotation ?? 0 };
}

export function drawTextLayout(ctx: CanvasRenderingContext2D, W: number, H: number, l: TextLayout, p: TextPlacement) {
  ctx.save();
  ctx.translate(p.x * W, p.y * H);
  if (p.rotation) ctx.rotate((p.rotation * Math.PI) / 180);
  l.draw(ctx);
  ctx.restore();
}

/** Bottom layer first, so higher text tracks draw on top. */
export function layerOrder(clips: Clip[]) {
  return [...clips].sort((a, b) => (a.lane ?? 0) - (b.lane ?? 0) || a.timelineStart - b.timelineStart);
}

export interface TextOverrides {
  /** Live (uncommitted) text for clips being dragged or typed into. */
  live?: Map<string, TextData> | null;
}

/** Draws the text clips active at time t. */
export function drawTextClips(ctx: CanvasRenderingContext2D, width: number, height: number, clips: Clip[], t: number, o: TextOverrides = {}) {
  if (!Number.isFinite(t)) return;
  for (const c of layerOrder(clips)) {
    if (!c.text || t < c.timelineStart || t >= clipEnd(c)) continue;
    const alpha = fadeAt(c, t);
    if (alpha <= 0) continue;
    const text = o.live?.get(c.id) ?? c.text;
    if (!text.content.trim()) continue;
    const l = layoutText(ctx, width, height, text);
    ctx.save();
    ctx.globalAlpha = alpha;
    drawTextLayout(ctx, width, height, l, placementOf(text, l, width, height));
    ctx.restore();
  }
}

let measureCtx: CanvasRenderingContext2D | null = null;
export const measureContext = () => (measureCtx ??= document.createElement('canvas').getContext('2d')!);
