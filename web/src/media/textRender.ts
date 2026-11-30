import { type Clip, clipEnd, fadeAt } from '../model/types';

/**
 * Draws the text clips active at time t onto a 2D canvas of any size. Everything is proportional to the
 * frame height, so the live preview (≤1280 px) and the export (720p…4K) look the same.
 */
export function drawTextClips(ctx: CanvasRenderingContext2D, width: number, height: number, clips: Clip[], t: number) {
  if (!Number.isFinite(t)) return;
  for (const c of clips) {
    if (!c.text || t < c.timelineStart || t >= clipEnd(c)) continue;
    const alpha = fadeAt(c, t);
    if (alpha <= 0) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    drawText(ctx, width, height, c.text.preset, c.text.content);
    ctx.restore();
  }
}

const FONT = '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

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

function drawText(ctx: CanvasRenderingContext2D, w: number, h: number, preset: string, content: string) {
  const u = h / 100; // 1% of frame height
  ctx.textBaseline = 'alphabetic';
  if (preset === 'title') {
    const size = 9 * u;
    ctx.font = `800 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    const lines = wrap(ctx, content, w * 0.84);
    const lh = size * 1.12;
    let y = h / 2 - ((lines.length - 1) * lh) / 2 + size * 0.35;
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 2.4 * u;
    ctx.shadowOffsetY = 0.4 * u;
    ctx.fillStyle = '#ffffff';
    for (const l of lines) { ctx.fillText(l, w / 2, y); y += lh; }
    return;
  }
  if (preset === 'lowerThird') {
    const [name = '', ...rest] = content.split('\n');
    const sub = rest.join(' ');
    const nameSize = 5.2 * u;
    const subSize = 3.3 * u;
    ctx.textAlign = 'left';
    ctx.font = `700 ${nameSize}px ${FONT}`;
    const nameW = ctx.measureText(name).width;
    ctx.font = `500 ${subSize}px ${FONT}`;
    const subW = sub ? ctx.measureText(sub).width : 0;
    const padX = 2.4 * u;
    const padY = 1.6 * u;
    const boxW = Math.min(w * 0.8, Math.max(nameW, subW) + padX * 2);
    const boxH = padY * 2 + nameSize + (sub ? subSize * 1.35 : 0);
    const x = w * 0.06;
    const y = h * 0.86 - boxH;
    ctx.fillStyle = 'rgba(12,13,16,0.78)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.fillStyle = '#f0b429';
    ctx.fillRect(x - 0.7 * u, y, 0.7 * u, boxH);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${nameSize}px ${FONT}`;
    ctx.fillText(name, x + padX, y + padY + nameSize * 0.82, boxW - padX * 2);
    if (sub) {
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.font = `500 ${subSize}px ${FONT}`;
      ctx.fillText(sub, x + padX, y + padY + nameSize + subSize * 1.15, boxW - padX * 2);
    }
    return;
  }
  // caption
  const size = 4.4 * u;
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  const lines = wrap(ctx, content, w * 0.78);
  const lh = size * 1.3;
  const padX = 1.6 * u;
  const padY = 0.9 * u;
  let y = h * 0.92 - (lines.length - 1) * lh;
  for (const l of lines) {
    const lw = ctx.measureText(l).width;
    ctx.fillStyle = 'rgba(0,0,0,0.62)';
    ctx.fillRect(w / 2 - lw / 2 - padX, y - size - padY + size * 0.2, lw + padX * 2, size + padY * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(l, w / 2, y);
    y += lh;
  }
}
