import { type Clip, type TextData, clipEnd, fadeAt } from '../model/types';

/**
 * One text renderer for the live preview, the on-screen drag box and the export, so text lands on the
 * same spot everywhere. Sizes are proportional to the frame height; positions are stored normalised
 * (0..1) per clip, so they survive any output size.
 */
const FONT = '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const MIN_SCALE = 0.3;
export const MAX_SCALE = 4;

export interface TextLayout {
  /** Unscaled size in frame pixels; drawing is centred on (0, 0). */
  w: number;
  h: number;
  draw(ctx: CanvasRenderingContext2D): void;
}

export interface TextPlacement { x: number; y: number; scale: number; rotation: number }

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(test).width > maxWidth) { out.push(line); line = word; } else line = test;
    }
    out.push(line);
  }
  return out;
}

export function layoutText(ctx: CanvasRenderingContext2D, W: number, H: number, text: TextData): TextLayout {
  const u = H / 100;
  const content = text.content;
  if (text.preset === 'title') {
    const size = 9 * u;
    const font = `800 ${size}px ${FONT}`;
    ctx.font = font;
    const lines = wrap(ctx, content, W * 0.84);
    const lh = size * 1.12;
    const w = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
    const h = lines.length * lh;
    return {
      w, h,
      draw(c) {
        c.font = font;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.shadowColor = 'rgba(0,0,0,0.55)';
        c.shadowBlur = 2.4 * u;
        c.shadowOffsetY = 0.4 * u;
        c.fillStyle = '#ffffff';
        lines.forEach((l, i) => c.fillText(l, 0, -h / 2 + lh * (i + 0.5)));
      },
    };
  }
  if (text.preset === 'lowerThird') {
    const [name = '', ...rest] = content.split('\n');
    const sub = rest.join(' ');
    const nameSize = 5.2 * u;
    const subSize = 3.3 * u;
    const nameFont = `700 ${nameSize}px ${FONT}`;
    const subFont = `500 ${subSize}px ${FONT}`;
    ctx.font = nameFont;
    const nameW = ctx.measureText(name).width;
    ctx.font = subFont;
    const subW = sub ? ctx.measureText(sub).width : 0;
    const padX = 2.4 * u;
    const padY = 1.6 * u;
    const bar = 0.7 * u;
    const boxW = Math.min(W * 0.8, Math.max(nameW, subW) + padX * 2);
    const boxH = padY * 2 + nameSize + (sub ? subSize * 1.35 : 0);
    const w = boxW + bar;
    return {
      w, h: boxH,
      draw(c) {
        const x = -w / 2 + bar;
        const y = -boxH / 2;
        c.fillStyle = 'rgba(12,13,16,0.78)';
        c.fillRect(x, y, boxW, boxH);
        c.fillStyle = '#f0b429';
        c.fillRect(x - bar, y, bar, boxH);
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        c.fillStyle = '#ffffff';
        c.font = nameFont;
        c.fillText(name, x + padX, y + padY + nameSize * 0.82, boxW - padX * 2);
        if (sub) {
          c.fillStyle = 'rgba(255,255,255,0.78)';
          c.font = subFont;
          c.fillText(sub, x + padX, y + padY + nameSize + subSize * 1.15, boxW - padX * 2);
        }
      },
    };
  }
  // caption
  const size = 4.4 * u;
  const font = `600 ${size}px ${FONT}`;
  ctx.font = font;
  const lines = wrap(ctx, content, W * 0.78);
  const widths = lines.map((l) => ctx.measureText(l).width);
  const lh = size * 1.3;
  const padX = 1.6 * u;
  const padY = 0.9 * u;
  const w = Math.max(1, ...widths) + padX * 2;
  const h = (lines.length - 1) * lh + size + padY * 2;
  return {
    w, h,
    draw(c) {
      c.font = font;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      lines.forEach((l, i) => {
        const cy = -h / 2 + padY + size / 2 + i * lh;
        c.fillStyle = 'rgba(0,0,0,0.62)';
        c.fillRect(-widths[i] / 2 - padX, cy - size / 2 - padY, widths[i] + padX * 2, size + padY * 2);
        c.fillStyle = '#ffffff';
        c.fillText(l, 0, cy + size * 0.04);
      });
    },
  };
}

/** Where a preset sits before anyone moves it. */
function defaultSpot(W: number, H: number, preset: TextData['preset'], l: TextLayout) {
  if (preset === 'lowerThird') return { x: (0.06 * W + l.w / 2) / W, y: (0.86 * H - l.h / 2) / H };
  if (preset === 'caption') return { x: 0.5, y: (0.94 * H - l.h / 2) / H };
  return { x: 0.5, y: 0.5 };
}

/** Half-extents (frame px) of the rotated, scaled box. */
export function halfExtents(l: TextLayout, scale: number, rotation: number) {
  const r = (rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  return { ex: ((c * l.w + s * l.h) / 2) * scale, ey: ((s * l.w + c * l.h) / 2) * scale };
}

/** Keeps the whole (rotated) text inside the frame; centres it if it's bigger than the frame. */
export function clampPlacement(p: TextPlacement, l: TextLayout, W: number, H: number): TextPlacement {
  const { ex, ey } = halfExtents(l, p.scale, p.rotation);
  const fx = ex / W;
  const fy = ey / H;
  const x = fx >= 0.5 ? 0.5 : Math.min(1 - fx, Math.max(fx, p.x));
  const y = fy >= 0.5 ? 0.5 : Math.min(1 - fy, Math.max(fy, p.y));
  return { ...p, x, y };
}

export function placementOf(text: TextData, l: TextLayout, W: number, H: number): TextPlacement {
  const d = defaultSpot(W, H, text.preset, l);
  return clampPlacement({ x: text.x ?? d.x, y: text.y ?? d.y, scale: text.scale ?? 1, rotation: text.rotation ?? 0 }, l, W, H);
}

export function drawTextLayout(ctx: CanvasRenderingContext2D, W: number, H: number, l: TextLayout, p: TextPlacement) {
  ctx.save();
  ctx.translate(p.x * W, p.y * H);
  if (p.rotation) ctx.rotate((p.rotation * Math.PI) / 180);
  if (p.scale !== 1) ctx.scale(p.scale, p.scale);
  l.draw(ctx);
  ctx.restore();
}

/** Draws the text clips active at time t. `override` swaps in live (uncommitted) data for one clip during a drag. */
export function drawTextClips(ctx: CanvasRenderingContext2D, width: number, height: number, clips: Clip[], t: number,
  override?: { id: string; text: TextData } | null) {
  if (!Number.isFinite(t)) return;
  for (const c of clips) {
    if (!c.text || t < c.timelineStart || t >= clipEnd(c)) continue;
    const alpha = fadeAt(c, t);
    if (alpha <= 0) continue;
    const text = override && override.id === c.id ? override.text : c.text;
    const l = layoutText(ctx, width, height, text);
    ctx.save();
    ctx.globalAlpha = alpha;
    drawTextLayout(ctx, width, height, l, placementOf(text, l, width, height));
    ctx.restore();
  }
}
