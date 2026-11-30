import { store } from '../model/store';
import type { Clip, TextData } from '../model/types';
import { preview } from './previewEngine';
import { layoutText, measureContext, placementOf } from './textRender';

/** Where a spot currently sits in the preview frame (resolving preset defaults). */
export function currentPlacement(text: TextData) {
  const { W, H } = preview.frameSize();
  const l = layoutText(measureContext(), W, H, text);
  return { ...placementOf(text, l, W, H), l, W, H };
}

export function selectedText(): Clip | null {
  const c = store.findClip(store.get().selectedClipId);
  return c?.kind === 'text' && c.text ? c : null;
}

/** Arrow-key nudge in output pixels. Repeated presses within a second are one undo step. */
export function nudgeSelected(dxPx: number, dyPx: number): boolean {
  const c = selectedText();
  if (!c) return false;
  const p = currentPlacement(c.text!);
  const r = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100000) / 100000;
  store.checkpointFor(`nudge:${c.id}`);
  store.setText(c.id, { x: r(p.x + dxPx / p.W), y: r(p.y + dyPx / p.H) });
  return true;
}

export function duplicateSelected(): boolean {
  const c = selectedText();
  if (!c) return false;
  const p = currentPlacement(c.text!);
  store.duplicateText(c.id, p);
  return true;
}

// ---- inline edit requests (from the timeline, the keyboard or the style bar) ----
type EditListener = (id: string) => void;
const editListeners = new Set<EditListener>();
export function onTextEditRequest(fn: EditListener) { editListeners.add(fn); return () => editListeners.delete(fn); }
export function requestTextEdit(id: string) {
  const c = store.findClip(id);
  if (!c?.text) return;
  if (store.get().playing) preview.pause();
  const t = store.get().playhead;
  if (t < c.timelineStart || t >= c.timelineStart + c.duration) preview.seek(c.timelineStart + Math.min(0.5, c.duration / 2));
  store.select(id);
  // Let the overlay render the spot's box first.
  requestAnimationFrame(() => editListeners.forEach((l) => l(id)));
}

/** Set when an inline edit ends, so the click that ended it doesn't also toggle playback. */
export const editState = { endedAt: 0, active: false };
