import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { preview } from '../media/previewEngine';
import {
  MAX_SCALE, MIN_SCALE, type TextLayout, type TextPlacement, clampPlacement, halfExtents, layoutText, placementOf,
} from '../media/textRender';
import { store, useStore } from '../model/store';
import { type Clip, clipEnd } from '../model/types';

/**
 * On-screen handles for text clips: drag a title anywhere in the frame (mouse, pen or touch), resize it
 * from the corner and rotate it from the knob. During a gesture nothing goes through the store: pointer
 * moves are coalesced to one update per animation frame, the box moves with a CSS transform and the
 * preview redraws only its text layer. The store (and one undo step) is updated on pointerup.
 */
const SNAP_PX = 8; // CSS px
const GUIDES = [1 / 3, 1 / 2, 2 / 3];

let measureCtx: CanvasRenderingContext2D | null = null;
const measure = () => (measureCtx ??= document.createElement('canvas').getContext('2d')!);

interface Frame { left: number; top: number; w: number; h: number; W: number; H: number; k: number }
type Mode = 'move' | 'scale' | 'rotate';
interface Gesture {
  clip: Clip; mode: Mode; el: HTMLElement; layout: TextLayout;
  startX: number; startY: number; start: TextPlacement; cur: TextPlacement;
  centerX: number; centerY: number; latest: { x: number; y: number } | null; raf: number; moved: boolean;
}

export function TextOverlay({ stage, canvas }: { stage: { current: HTMLElement | null }; canvas: { current: HTMLCanvasElement | null } }) {
  const playing = useStore((s) => s.playing);
  const playhead = useStore((s) => s.playhead);
  const textClips = useStore((s) => s.project.textClips);
  const selectedId = useStore((s) => s.selectedClipId);
  const hasVideo = useStore((s) => s.project.videoClips.length > 0);
  const [frame, setFrame] = useState<Frame | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const guideX = useRef<HTMLDivElement>(null);
  const guideY = useRef<HTMLDivElement>(null);

  // Where the picture actually is inside the letterboxed canvas element.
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
  useLayoutEffect(measureFrame); // the canvas resolution follows the first clip; re-check after renders

  if (!frame || playing || !hasVideo) return null;
  const visible = textClips.filter((c) => c.text && playhead >= c.timelineStart && playhead < clipEnd(c));

  const boxStyle = (l: TextLayout, p: TextPlacement) => {
    const bw = l.w * p.scale * frame.k;
    const bh = l.h * p.scale * frame.k;
    return {
      width: `${bw}px`, height: `${bh}px`,
      transform: `translate3d(${p.x * frame.w - bw / 2}px, ${p.y * frame.h - bh / 2}px, 0) rotate(${p.rotation}deg)`,
    };
  };

  const showGuides = (gx: number | null, gy: number | null) => {
    if (guideX.current) guideX.current.style.cssText = gx === null ? 'opacity:0' : `opacity:1;transform:translate3d(${gx * frame.w}px,0,0)`;
    if (guideY.current) guideY.current.style.cssText = gy === null ? 'opacity:0' : `opacity:1;transform:translate3d(0,${gy * frame.h}px,0)`;
  };

  const apply = () => {
    const g = gesture.current;
    if (!g) return;
    g.raf = 0;
    const pt = g.latest;
    if (!pt) return;
    const { W, H, k } = frame;
    let next: TextPlacement = g.start;
    let gx: number | null = null;
    let gy: number | null = null;
    if (g.mode === 'move') {
      let x = g.start.x + (pt.x - g.startX) / k / W;
      let y = g.start.y + (pt.y - g.startY) / k / H;
      const tx = SNAP_PX / (k * W);
      const ty = SNAP_PX / (k * H);
      for (const c of GUIDES) {
        if (Math.abs(x - c) < tx) { x = c; gx = c; }
        if (Math.abs(y - c) < ty) { y = c; gy = c; }
      }
      next = clampPlacement({ ...g.start, x, y }, g.layout, W, H);
      if (gx !== null && Math.abs(next.x - gx) > 1e-6) gx = null;
      if (gy !== null && Math.abs(next.y - gy) > 1e-6) gy = null;
    } else if (g.mode === 'scale') {
      const d0 = Math.hypot(g.startX - g.centerX, g.startY - g.centerY) || 1;
      const d = Math.hypot(pt.x - g.centerX, pt.y - g.centerY);
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, (g.start.scale * d) / d0));
      next = clampPlacement({ ...g.start, scale }, g.layout, W, H);
    } else {
      let deg = (Math.atan2(pt.y - g.centerY, pt.x - g.centerX) * 180) / Math.PI + 90;
      deg = ((deg + 540) % 360) - 180;
      const snap = Math.round(deg / 45) * 45;
      if (Math.abs(deg - snap) < (snap % 90 === 0 ? 5 : 3)) deg = snap;
      next = clampPlacement({ ...g.start, rotation: Math.round(deg * 10) / 10 }, g.layout, W, H);
    }
    g.cur = next;
    const st = boxStyle(g.layout, next);
    g.el.style.width = st.width;
    g.el.style.height = st.height;
    g.el.style.transform = st.transform;
    showGuides(gx, gy);
    preview.setTextOverride({ id: g.clip.id, text: { ...g.clip.text!, ...next } });
  };

  const begin = (e: PointerEvent, clip: Clip, mode: Mode, l: TextLayout, p: TextPlacement) => {
    e.stopPropagation();
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).closest('.text-box') as HTMLElement;
    box.setPointerCapture(e.pointerId);
    if (store.get().selectedClipId !== clip.id) store.select(clip.id);
    const sr = stage.current!.getBoundingClientRect();
    gesture.current = {
      clip, mode, el: box, layout: l, startX: e.clientX, startY: e.clientY, start: p, cur: p,
      centerX: sr.left + frame.left + p.x * frame.w, centerY: sr.top + frame.top + p.y * frame.h,
      latest: null, raf: 0, moved: false,
    };
    box.classList.add('dragging');
    stage.current?.classList.add('text-dragging');
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < 2) return;
    g.moved = true;
    g.latest = { x: e.clientX, y: e.clientY };
    if (!g.raf) g.raf = requestAnimationFrame(apply);
  };
  const end = () => {
    const g = gesture.current;
    if (!g) return;
    if (g.raf) cancelAnimationFrame(g.raf);
    if (g.moved) apply();
    gesture.current = null;
    g.el.classList.remove('dragging');
    stage.current?.classList.remove('text-dragging');
    showGuides(null, null);
    if (g.moved) {
      const r = (v: number) => Math.round(v * 10000) / 10000;
      store.checkpoint();
      store.setText(g.clip.id, { x: r(g.cur.x), y: r(g.cur.y), scale: r(g.cur.scale), rotation: g.cur.rotation });
    }
    preview.setTextOverride(null);
  };

  return (
    <div class="text-overlay" style={{ left: `${frame.left}px`, top: `${frame.top}px`, width: `${frame.w}px`, height: `${frame.h}px` }}>
      <div class="snap-guide v" ref={guideX} />
      <div class="snap-guide h" ref={guideY} />
      {visible.map((clip) => {
        const l = layoutText(measure(), frame.W, frame.H, clip.text!);
        const p = placementOf(clip.text!, l, frame.W, frame.H);
        const selected = clip.id === selectedId;
        // Near the top edge the rotate knob would be clipped: put it below the box instead.
        const knobBelow = p.y * frame.h - (halfExtents(l, p.scale, p.rotation).ey * frame.k) < 44;
        return (
          <div key={clip.id} class={`text-box ${selected ? 'selected' : ''} ${knobBelow ? 'knob-below' : ''}`} data-text-box={clip.id} style={boxStyle(l, p)}
            role="button" aria-label={`Text: ${clip.text!.content.split('\n')[0]}. Drag to move`}
            onPointerDown={(e) => begin(e, clip, 'move', l, p)} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
            onLostPointerCapture={end} onClick={(e) => e.stopPropagation()}
            onDblClick={(e) => { e.stopPropagation(); (document.querySelector('.text-inspector textarea') as HTMLTextAreaElement | null)?.focus(); }}>
            {selected && (
              <>
                <span class="tb-handle rotate" data-handle="rotate" title="Rotate (snaps to 0°/45°/90°)"
                  onPointerDown={(e) => begin(e, clip, 'rotate', l, p)} />
                <span class="tb-handle scale" data-handle="scale" title="Resize"
                  onPointerDown={(e) => begin(e, clip, 'scale', l, p)} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
