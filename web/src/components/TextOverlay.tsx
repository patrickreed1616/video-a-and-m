import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { fontCss, fontWeight } from '../media/fonts';
import { preview } from '../media/previewEngine';
import { editState, onTextEditRequest } from '../media/textActions';
import { AUTO_WRAP, LINE_HEIGHT, type TextLayout, type TextPlacement, layerOrder, layoutText, measureContext, placementOf } from '../media/textRender';
import { MAX_SIZE, MIN_SIZE, MIN_WIDTH, styleOf } from '../model/textStyle';
import { store, useStore } from '../model/store';
import { type Clip, type TextData, clipEnd } from '../model/types';
import { StyleBar } from './StyleBar';

/**
 * Text spots on the preview. Drag a spot anywhere (mouse, pen or touch); corners scale it, the side
 * handles change the wrap width (Shift keeps the ratio), the knob rotates it; double-click/double-tap
 * types straight onto it. During a gesture nothing goes through the store: pointer moves are coalesced
 * to one update per animation frame, the box moves with CSS transforms and the preview redraws only
 * its text layer. The store (one undo step) is updated on pointerup.
 */
const SNAP_PX = 5; // gentle: only within 5 CSS px; hold Alt/Option to place freely
const SAFE = 0.05; // safe-margin guide (visual only)
const DOUBLE_TAP_MS = 400;

interface Frame { left: number; top: number; w: number; h: number; W: number; H: number; k: number }
type Mode = 'move' | 'corner' | 'side-l' | 'side-r' | 'rotate';
interface Gesture {
  clip: Clip; mode: Mode; el: HTMLElement; startX: number; startY: number;
  start: TextPlacement; l0: TextLayout; patch: Partial<TextData>; centerX: number; centerY: number;
  latest: { x: number; y: number; shift: boolean; alt: boolean } | null; raf: number; moved: boolean; downAt: number;
}

function halfExtents(w: number, h: number, rotation: number) {
  const r = (rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  return { ex: (c * w + s * h) / 2, ey: (s * w + c * h) / 2 };
}

/** Ids of the spots visible at the playhead; the overlay only re-renders when this set changes. */
const visibleKey = (s: ReturnType<typeof store.get>) => s.project.textClips.filter((c) => s.playhead >= c.timelineStart && s.playhead < clipEnd(c)).map((c) => c.id).join(',');

export function TextOverlay({ stage, canvas }: { stage: { current: HTMLElement | null }; canvas: { current: HTMLCanvasElement | null } }) {
  const playing = useStore((s) => s.playing);
  const visibleIds = useStore(visibleKey);
  const textClips = useStore((s) => s.project.textClips);
  const selectedId = useStore((s) => s.selectedClipId);
  const hasVideo = useStore((s) => s.project.videoClips.length > 0);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ id: string; at: number; x: number; y: number } | null>(null);
  const guideX = useRef<HTMLDivElement>(null);
  const guideY = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const measureFrame = () => {
    const st = stage.current;
    const cv = canvas.current;
    if (!st || !cv || !cv.width || !cv.height) return;
    const sr = st.getBoundingClientRect();
    const cr = cv.getBoundingClientRect();
    const a = cv.width / cv.height;
    const w = Math.min(cr.width, cr.height * a);
    const h = w / a;
    const next = { left: cr.left - sr.left + (cr.width - w) / 2, top: cr.top - sr.top + (cr.height - h) / 2, w, h, W: cv.width, H: cv.height, k: w / cv.width };
    setFrame((f) => (f && Math.abs(f.w - next.w) < 0.5 && Math.abs(f.left - next.left) < 0.5 && Math.abs(f.top - next.top) < 0.5 && f.W === next.W && f.H === next.H ? f : next));
  };
  useEffect(() => {
    const st = stage.current;
    if (!st) return;
    const ro = new ResizeObserver(measureFrame);
    ro.observe(st);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(measureFrame);
  useEffect(() => onTextEditRequest((id) => setEditing(id)), []);
  // Drop the editor if its spot disappears (undo, delete).
  useEffect(() => { if (editing && !textClips.some((c) => c.id === editing)) setEditing(null); }, [textClips, editing]);

  if (!frame || !hasVideo) return null;
  const ids = new Set(visibleIds ? visibleIds.split(',') : []);
  const visible = layerOrder(textClips.filter((c) => c.text && ids.has(c.id)));
  const { W, H, k } = frame;

  const boxStyle = (l: TextLayout, p: TextPlacement) => {
    const bw = l.w * k;
    const bh = l.h * k;
    return { width: `${bw}px`, height: `${bh}px`, transform: `translate3d(${p.x * frame.w - bw / 2}px, ${p.y * frame.h - bh / 2}px, 0) rotate(${p.rotation}deg)` };
  };
  const shown = useRef<[number | null, number | null]>([null, null]);
  const showGuides = (gx: number | null, gy: number | null) => {
    if (shown.current[0] === gx && shown.current[1] === gy) return; // no style writes unless a guide changes
    shown.current = [gx, gy];
    if (guideX.current) guideX.current.style.cssText = gx === null ? 'opacity:0' : `opacity:1;transform:translate3d(${gx * frame.w}px,0,0)`;
    if (guideY.current) guideY.current.style.cssText = gy === null ? 'opacity:0' : `opacity:1;transform:translate3d(0,${gy * frame.h}px,0)`;
  };

  // ---- gestures ----------------------------------------------------------
  // Hide the style bar and show the safe margin with inline styles on just those two elements (toggling a
  // class on the stage restyled the whole subtree and cost a visible hitch on the first frame of a drag).
  const dragChrome = (on: boolean) => {
    const bar = root.current?.querySelector<HTMLElement>('.style-bar');
    const safe = root.current?.querySelector<HTMLElement>('.safe-guide');
    if (bar) bar.style.visibility = on ? 'hidden' : '';
    if (safe) { safe.style.transition = on ? 'none' : ''; safe.style.opacity = on ? '1' : ''; }
  };
  const apply = () => {
    const g = gesture.current;
    if (!g) return;
    g.raf = 0;
    const pt = g.latest;
    if (!pt) return;
    const text = g.clip.text!;
    const st0 = styleOf(text);
    let patch: Partial<TextData> = {};
    let gx: number | null = null;
    let gy: number | null = null;
    if (g.mode === 'move') {
      let x = g.start.x + (pt.x - g.startX) / k / W;
      let y = g.start.y + (pt.y - g.startY) / k / H;
      if (!pt.alt) {
        const { ex, ey } = halfExtents(g.l0.w, g.l0.h, g.start.rotation);
        const tx = SNAP_PX / (k * W);
        const ty = SNAP_PX / (k * H);
        // centre to centre/thirds, or an edge to the safe margin, whichever is closest
        const snap = (v: number, half: number, t: number) => {
          let best: { v: number; line: number; d: number } | null = null;
          for (const c of [1 / 3, 1 / 2, 2 / 3]) { const d = Math.abs(v - c); if (d < t && (!best || d < best.d)) best = { v: c, line: c, d }; }
          for (const [edge, sign] of [[SAFE, -1], [1 - SAFE, 1]] as const) {
            const d = Math.abs(v + sign * half - edge);
            if (d < t && (!best || d < best.d)) best = { v: edge - sign * half, line: edge, d };
          }
          return best;
        };
        const sx = snap(x, ex / W, tx);
        const sy = snap(y, ey / H, ty);
        if (sx) { x = sx.v; gx = sx.line; }
        if (sy) { y = sy.v; gy = sy.line; }
      }
      patch = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    } else if (g.mode === 'corner') {
      const d0 = Math.hypot(g.startX - g.centerX, g.startY - g.centerY) || 1;
      const f0 = Math.hypot(pt.x - g.centerX, pt.y - g.centerY) / d0;
      const f = Math.min(MAX_SIZE / st0.size, Math.max(MIN_SIZE / st0.size, f0));
      patch = { size: st0.size * f, scale: undefined, width: st0.width == null ? undefined : st0.width * f };
    } else if (g.mode === 'side-l' || g.mode === 'side-r') {
      const r = (g.start.rotation * Math.PI) / 180;
      const along = ((pt.x - g.startX) * Math.cos(r) + (pt.y - g.startY) * Math.sin(r)) / k; // frame px along the box's x axis
      const sign = g.mode === 'side-r' ? 1 : -1;
      const minBox = MIN_WIDTH * W + 2 * g.l0.pad;
      const box = Math.max(minBox, g.l0.w + sign * along);
      if (pt.shift) {
        const f = Math.min(MAX_SIZE / st0.size, Math.max(MIN_SIZE / st0.size, box / g.l0.w));
        patch = { size: st0.size * f, scale: undefined, width: (g.l0.contentW * f) / W };
      } else {
        patch = { size: st0.size, scale: undefined, width: Math.max(MIN_WIDTH, (box - 2 * g.l0.pad) / W) };
      }
      // keep the opposite edge where it was
      const grow = (pt.shift ? g.l0.w * (patch.size! / st0.size) : box) - g.l0.w;
      patch.x = g.start.x + (sign * grow * Math.cos(r)) / 2 / W;
      patch.y = g.start.y + (sign * grow * Math.sin(r)) / 2 / H;
    } else {
      let deg = (Math.atan2(pt.y - g.centerY, pt.x - g.centerX) * 180) / Math.PI + 90;
      deg = ((deg + 540) % 360) - 180;
      if (!pt.alt) { const s = Math.round(deg / 45) * 45; if (Math.abs(deg - s) < 3) deg = s; }
      patch = { rotation: Math.round(deg * 10) / 10 };
    }
    g.patch = patch;
    const live = { ...text, ...patch };
    const l = layoutText(measureContext(), W, H, live);
    const st = boxStyle(l, placementOf(live, l, W, H));
    g.el.style.width = st.width;
    g.el.style.height = st.height;
    g.el.style.transform = st.transform;
    showGuides(gx, gy);
    preview.setLiveText(g.clip.id, live);
  };

  const begin = (e: PointerEvent, clip: Clip, mode: Mode, l: TextLayout, p: TextPlacement) => {
    e.stopPropagation();
    e.preventDefault();
    if (editing && editing !== clip.id) (document.activeElement as HTMLElement | null)?.blur();
    if (editing === clip.id) return; // typing: let the editor have the pointer
    const box = (e.currentTarget as HTMLElement).closest('.text-box') as HTMLElement;
    box.setPointerCapture(e.pointerId);
    if (store.get().playing) preview.pause(); // selecting while playing pauses (obvious, and editing needs a still frame)
    if (store.get().selectedClipId !== clip.id) store.select(clip.id);
    const sr = stage.current!.getBoundingClientRect();
    gesture.current = {
      clip, mode, el: box, startX: e.clientX, startY: e.clientY, start: p, l0: l, patch: {},
      centerX: sr.left + frame.left + p.x * frame.w, centerY: sr.top + frame.top + p.y * frame.h, latest: null, raf: 0, moved: false, downAt: e.timeStamp, // input time, not handling time: a busy frame can't break a double-tap
    };
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    if (!g.moved) {
      if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 3) return;
      g.moved = true;
      g.el.classList.add('dragging');
      dragChrome(true);
    }
    g.latest = { x: e.clientX, y: e.clientY, shift: e.shiftKey, alt: e.altKey };
    if (!g.raf) g.raf = requestAnimationFrame(apply);
  };
  const end = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    if (g.raf) cancelAnimationFrame(g.raf);
    if (g.moved) {
      gesture.current = g;
      apply();
      gesture.current = null;
      g.el.classList.remove('dragging');
      dragChrome(false);
      showGuides(null, null);
      const r = (v: number | undefined) => (v === undefined ? undefined : Math.round(v * 10000) / 10000);
      const patch: Partial<TextData> = { ...g.patch };
      for (const key of ['x', 'y', 'size', 'width'] as const) if (key in patch) patch[key] = r(patch[key]);
      store.checkpoint();
      store.setText(g.clip.id, patch);
      preview.setLiveText(g.clip.id, null);
      lastTap.current = null;
    } else if (g.mode === 'move' && e.type === 'pointerup') {
      // tap: a second tap on the same spot soon after opens the inline editor (works for touch too)
      // timed from pointerdown to pointerdown: a slow finger lift doesn't break the double-tap
      const prev = lastTap.current;
      const now = g.downAt;
      if (prev && prev.id === g.clip.id && now - prev.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 24) {
        lastTap.current = null;
        setEditing(g.clip.id);
      } else lastTap.current = { id: g.clip.id, at: now, x: e.clientX, y: e.clientY };
    }
  };

  const selected = visible.find((c) => c.id === selectedId) ?? null;
  return (
    <div ref={root} class={`text-overlay ${playing ? 'playing' : ''} ${selected ? 'has-selection' : ''}`}
      style={{ left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.w}px`, height: `${frame.h}px` }}>
      <div class="safe-guide" style={{ inset: `${SAFE * 100}%` }} aria-hidden="true" />
      <div class="snap-guide v" ref={guideX} />
      <div class="snap-guide h" ref={guideY} />
      {visible.map((clip) => {
        const l = layoutText(measureContext(), W, H, clip.text!);
        const p = placementOf(clip.text!, l, W, H);
        const isSel = clip.id === selectedId;
        const isEditing = clip.id === editing;
        const { ey } = halfExtents(l.w, l.h, p.rotation);
        const knobBelow = (p.y * H - ey) * k < 44;
        const handle = (mode: Mode, cls: string, title: string) => (
          <span class={`tb-handle ${cls}`} data-handle={cls} title={title} onPointerDown={(e) => begin(e, clip, mode, l, p)} />
        );
        return (
          <div key={clip.id} class={`text-box ${isSel ? 'selected' : ''} ${isEditing ? 'editing' : ''} ${knobBelow ? 'knob-below' : ''}`}
            data-text-box={clip.id} style={boxStyle(l, p)} role="button"
            aria-label={`Text: ${clip.text!.content.split('\n')[0]}. Drag to move, double-click to type`}
            title={playing ? 'Click to pause and select' : 'Drag to move · double-click to type'}
            onPointerDown={(e) => begin(e, clip, 'move', l, p)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
            onLostPointerCapture={end} onClick={(e) => e.stopPropagation()} onDblClick={(e) => { e.stopPropagation(); setEditing(clip.id); }}>
            {isSel && !isEditing && !playing && (
              <>
                {handle('rotate', 'rotate', 'Rotate (Alt: no snapping)')}
                {handle('corner', 'corner nw', 'Resize text')}
                {handle('corner', 'corner ne', 'Resize text')}
                {handle('corner', 'corner sw', 'Resize text')}
                {handle('corner', 'corner se', 'Resize text')}
                {handle('side-l', 'side l', 'Box width: text re-wraps (Shift keeps the ratio)')}
                {handle('side-r', 'side r', 'Box width: text re-wraps (Shift keeps the ratio)')}
              </>
            )}
          </div>
        );
      })}
      {editing && (() => {
        const clip = visible.find((c) => c.id === editing);
        return clip ? <InlineEditor key={editing} clip={clip} frame={frame} onDone={() => setEditing(null)} /> : null;
      })()}
      {selected && !playing && !editing && <StyleBar clip={selected} frame={frame} onEdit={() => setEditing(selected.id)} />}
    </div>
  );
}

/**
 * Type straight onto the picture. The canvas keeps drawing the real text (live, as you type), and this
 * editable layer on top uses the same font, size and wrap width, with transparent glyphs, so you see
 * the caret and selection exactly where the rendered text is. Enter, Esc or clicking away commits;
 * Shift+Enter adds a line.
 */
function InlineEditor({ clip, frame, onDone }: { clip: Clip; frame: Frame; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const text = clip.text!;
  const { W, H, k } = frame;
  const l = layoutText(measureContext(), W, H, text);
  const p = placementOf(text, l, W, H);
  const st = styleOf(text);

  useLayoutEffect(() => { // layout effect: focus before the next keystroke can land elsewhere
    const el = ref.current!;
    el.textContent = text.content;
    editState.active = true;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return () => { editState.active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const last = useRef(text.content);
  const read = () => {
    if (ref.current) last.current = ref.current.innerText.replace(/\n$/, '');
    return last.current;
  };
  const raf = useRef(0);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    cancelAnimationFrame(raf.current); // a queued live-text frame must not re-apply after commit
    editState.endedAt = performance.now();
    const content = read();
    preview.setLiveText(clip.id, null);
    if (!content.trim()) {
      store.select(clip.id);
      store.deleteSelected(); // an emptied spot is removed (undo brings it back)
    } else if (content !== text.content) {
      store.checkpoint();
      store.setText(clip.id, { content });
    }
    onDone();
  };
  const onInput = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => { raf.current = 0; if (!done.current) preview.setLiveText(clip.id, { ...text, content: read() || ' ' }); });
  };

  const weight = fontWeight(st.font, st.weight);
  const fixed = st.width != null;
  return (
    <div class="text-editor-anchor" style={{ transform: `translate3d(${p.x * frame.w}px, ${p.y * frame.h}px, 0) rotate(${p.rotation}deg)` }}>
      <div ref={ref} class="text-editor" contentEditable={'plaintext-only' as unknown as boolean} spellcheck={false} role="textbox" aria-multiline="true" aria-label="Edit text"
        style={{
          font: `${weight} ${l.px * k}px ${fontCss(st.font)}`, lineHeight: String(LINE_HEIGHT), textAlign: st.align,
          padding: `${l.pad * k}px`, caretColor: st.color === '#000000' ? '#f0b429' : st.color,
          width: fixed ? `${l.w * k}px` : 'max-content', maxWidth: fixed ? undefined : `${(AUTO_WRAP * W + 2 * l.pad) * k}px`,
          minWidth: `${Math.max(l.w * k, 24)}px`,
        }}
        onInput={onInput} onBlur={commit} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Escape') { e.preventDefault(); commit(); }
        }} />
    </div>
  );
}
