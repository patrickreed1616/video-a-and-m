import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { FONTS, fontInfo, fontWeight } from '../media/fonts';
import { duplicateSelected } from '../media/textActions';
import { layoutText, measureContext, placementOf } from '../media/textRender';
import { DEFAULT_BOX, DEFAULT_OUTLINE, MAX_SIZE, MIN_SIZE, styleOf } from '../model/textStyle';
import { MAX_TEXT_LANES, store } from '../model/store';
import type { Clip, FontId, TextAlign, TextData } from '../model/types';
import { Icon } from './Icon';

interface Frame { w: number; h: number; W: number; H: number; k: number }

/** One discrete change = one undo step; drags of a slider/colour/stepper on the same field share one. */
function set(clip: Clip, patch: Partial<TextData>, coalesce?: string) {
  if (coalesce) store.checkpointFor(`style:${clip.id}:${coalesce}`);
  else store.checkpoint();
  store.setText(clip.id, patch);
}

/** Compact floating bar next to the selected spot (replaces the old big text panel). */
export function StyleBar({ clip, frame, onEdit }: { clip: Clip; frame: Frame; onEdit: () => void }) {
  const text = clip.text!;
  const st = styleOf(text);
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<'box' | 'fx' | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const l = layoutText(measureContext(), frame.W, frame.H, text);
  const p = placementOf(text, l, frame.W, frame.H);

  // Sit under the spot (or above it when there's no room), kept inside the preview.
  useLayoutEffect(() => {
    const el = ref.current;
    const stage = el?.closest('.player-stage') as HTMLElement | null;
    const overlay = el?.parentElement;
    if (!el || !stage || !overlay) return;
    const r = (p.rotation * Math.PI) / 180;
    const ey = ((Math.abs(Math.sin(r)) * l.w + Math.abs(Math.cos(r)) * l.h) / 2) * frame.k;
    const cx = p.x * frame.w;
    const cy = p.y * frame.h;
    const bw = el.offsetWidth;
    const bh = el.offsetHeight;
    const ox = overlay.offsetLeft;
    const oy = overlay.offsetTop;
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    let top = cy + ey + (p.rotation ? 18 : 14);
    if (oy + top + bh > sh - 4) top = cy - ey - bh - 44; // above (clear of the rotate knob)
    top = Math.max(-oy + 4, Math.min(sh - oy - bh - 4, top));
    const left = Math.max(-ox + 4, Math.min(sw - ox - bw - 4, cx - bw / 2));
    setPos((old) => (old && Math.abs(old.left - left) < 0.5 && Math.abs(old.top - top) < 0.5 ? old : { left, top }));
  });

  const weights = fontInfo(st.font).weights;
  const lane = clip.lane ?? 0;
  const stop = (e: Event) => e.stopPropagation();
  return (
    <div ref={ref} class="style-bar" role="toolbar" aria-label="Text style" onPointerDown={stop} onClick={stop} onDblClick={stop}
      style={pos ? { transform: `translate3d(${pos.left}px, ${pos.top}px, 0)` } : { visibility: 'hidden' }}>
      <select class="sb-font" aria-label="Typeface" value={st.font} title="Typeface"
        onChange={(e) => { const font = (e.target as HTMLSelectElement).value as FontId; set(clip, { font, weight: fontWeight(font, st.weight) }); }}>
        {FONTS.map((f) => <option key={f.id} value={f.id} style={{ fontFamily: f.css }}>{f.label}</option>)}
      </select>
      <div class="sb-size" title="Font size (% of the frame height)">
        <button type="button" aria-label="Smaller" onClick={() => set(clip, { size: Math.max(MIN_SIZE, Math.round((st.size - 0.5) * 10) / 10), scale: undefined }, 'size')}>−</button>
        <input type="number" aria-label="Font size" min={MIN_SIZE} max={MAX_SIZE} step={0.5} value={Math.round(st.size * 10) / 10}
          onChange={(e) => { const v = parseFloat((e.target as HTMLInputElement).value); if (Number.isFinite(v)) set(clip, { size: Math.min(MAX_SIZE, Math.max(MIN_SIZE, v)), scale: undefined }, 'size'); }} />
        <button type="button" aria-label="Bigger" onClick={() => set(clip, { size: Math.min(MAX_SIZE, Math.round((st.size + 0.5) * 10) / 10), scale: undefined }, 'size')}>+</button>
      </div>
      <select class="sb-weight" aria-label="Weight" value={String(fontWeight(st.font, st.weight))} disabled={weights.length < 2} title="Weight"
        onChange={(e) => set(clip, { weight: Number((e.target as HTMLSelectElement).value) })}>
        {weights.map((w) => <option key={w} value={w}>{({ 400: 'Regular', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' } as Record<number, string>)[w] ?? w}</option>)}
      </select>
      <label class="sb-color" title="Text colour" style={{ '--sw': st.color }}>
        <input type="color" aria-label="Text colour" value={st.color} onInput={(e) => set(clip, { color: (e.target as HTMLInputElement).value }, 'color')} />
      </label>
      <div class="sb-seg" role="group" aria-label="Alignment">
        {(['left', 'center', 'right'] as TextAlign[]).map((a) => (
          <button key={a} type="button" class={st.align === a ? 'on' : ''} aria-pressed={st.align === a} aria-label={`Align ${a}`} title={`Align ${a}`}
            onClick={() => set(clip, { align: a })}><Icon name={`align-${a}`} size={14} /></button>
        ))}
      </div>
      <span class="sb-sep" />
      <div class="sb-menu-wrap">
        <button type="button" class={`sb-btn ${st.box ? 'on' : ''} ${menu === 'box' ? 'open' : ''}`} aria-haspopup="dialog" aria-expanded={menu === 'box'} title="Background box"
          onClick={() => setMenu(menu === 'box' ? null : 'box')}><Icon name="box" size={14} /></button>
        {menu === 'box' && (
          <div class="sb-pop" role="dialog" aria-label="Background box">
            <label class="sb-row"><input type="checkbox" checked={!!st.box} onChange={(e) => set(clip, { box: (e.target as HTMLInputElement).checked ? { ...DEFAULT_BOX } : null })} /> Background box</label>
            {st.box && (
              <>
                <label class="sb-row">Colour <input type="color" value={st.box.color} onInput={(e) => set(clip, { box: { ...st.box!, color: (e.target as HTMLInputElement).value } }, 'boxColor')} /></label>
                <Range label="Opacity" min={0} max={1} step={0.05} value={st.box.opacity} fmt={(v) => `${Math.round(v * 100)}%`} onInput={(v) => set(clip, { box: { ...st.box!, opacity: v } }, 'boxOpacity')} />
                <Range label="Padding" min={0} max={1.5} step={0.05} value={st.box.pad} fmt={(v) => v.toFixed(2)} onInput={(v) => set(clip, { box: { ...st.box!, pad: v } }, 'boxPad')} />
                <Range label="Radius" min={0} max={1} step={0.05} value={st.box.radius} fmt={(v) => v.toFixed(2)} onInput={(v) => set(clip, { box: { ...st.box!, radius: v } }, 'boxRadius')} />
              </>
            )}
          </div>
        )}
      </div>
      <div class="sb-menu-wrap">
        <button type="button" class={`sb-btn ${st.outline || st.shadow ? 'on' : ''} ${menu === 'fx' ? 'open' : ''}`} aria-haspopup="dialog" aria-expanded={menu === 'fx'} title="Outline and shadow"
          onClick={() => setMenu(menu === 'fx' ? null : 'fx')}><Icon name="outline" size={14} /></button>
        {menu === 'fx' && (
          <div class="sb-pop" role="dialog" aria-label="Outline and shadow">
            <label class="sb-row"><input type="checkbox" checked={st.shadow} onChange={(e) => set(clip, { shadow: (e.target as HTMLInputElement).checked })} /> Drop shadow</label>
            <label class="sb-row"><input type="checkbox" checked={!!st.outline} onChange={(e) => set(clip, { outline: (e.target as HTMLInputElement).checked ? { ...DEFAULT_OUTLINE } : null })} /> Outline</label>
            {st.outline && (
              <>
                <label class="sb-row">Colour <input type="color" value={st.outline.color} onInput={(e) => set(clip, { outline: { ...st.outline!, color: (e.target as HTMLInputElement).value } }, 'olColor')} /></label>
                <Range label="Width" min={0.02} max={0.25} step={0.01} value={st.outline.width} fmt={(v) => v.toFixed(2)} onInput={(v) => set(clip, { outline: { ...st.outline!, width: v } }, 'olWidth')} />
              </>
            )}
          </div>
        )}
      </div>
      <span class="sb-sep" />
      <button type="button" class="sb-btn" title="Type on the picture (double-click the text, or Enter)" aria-label="Edit text" onClick={onEdit}><Icon name="edit" size={14} /></button>
      <button type="button" class="sb-btn" title="Bring forward (move up a text track)" aria-label="Bring forward" disabled={lane >= MAX_TEXT_LANES - 1}
        onClick={() => { store.checkpoint(); store.move(clip, 0, lane + 1); }}><Icon name="layer-up" size={14} /></button>
      <button type="button" class="sb-btn" title="Send backward (move down a text track)" aria-label="Send backward" disabled={lane <= 0}
        onClick={() => { store.checkpoint(); store.move(clip, 0, lane - 1); }}><Icon name="layer-down" size={14} /></button>
      <button type="button" class="sb-btn" title="Duplicate (Ctrl/Cmd+D)" aria-label="Duplicate" onClick={() => duplicateSelected()}><Icon name="copy" size={14} /></button>
      <button type="button" class="sb-btn danger" title="Delete (Delete)" aria-label="Delete text" onClick={() => store.deleteSelected()}><Icon name="trash" size={14} /></button>
    </div>
  );
}

function Range({ label, min, max, step, value, fmt, onInput }: { label: string; min: number; max: number; step: number; value: number; fmt: (v: number) => string; onInput: (v: number) => void }) {
  return (
    <label class="sb-row sb-range">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onInput={(e) => onInput(parseFloat((e.target as HTMLInputElement).value))} />
      <span class="sb-val">{fmt(value)}</span>
    </label>
  );
}
