import { useEffect, useState } from 'preact/hooks';
import {
  type Adjustments,
  type Clip,
  type ClipKind,
  MIN_CLIP,
  type TextData,
  type TextPreset,
  NEUTRAL_ADJUSTMENTS,
  type Project,
  clipEnd,
  maxTransition,
  packVideo,
  projectDuration,
  sortAudio,
  uid,
} from './types';

export interface EditorState {
  project: Project;
  selectedClipId: string | null;
  playhead: number;
  playing: boolean;
  /** Requested zoom; use zoomOf(state) for the effective, clamped value. */
  pixelsPerSecond: number;
  /** Visible width of the timeline track area in px (measured by the Timeline). */
  viewportWidth: number;
  canUndo: boolean;
  canRedo: boolean;
}

type Listener = () => void;
export type TrimEdge = 'start' | 'end';

/** Tiny observable store with snapshot-based undo/redo. */
export class EditorStore {
  private state: EditorState = {
    project: emptyProject(),
    selectedClipId: null,
    playhead: 0,
    playing: false,
    pixelsPerSecond: 60,
    viewportWidth: 800,
    canUndo: false,
    canRedo: false,
  };
  private listeners = new Set<Listener>();
  private undoStack: Project[] = [];
  private redoStack: Project[] = [];

  get = () => this.state;

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private set(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  // ---- undo -------------------------------------------------------------
  /** Snapshot before an edit. Continuous gestures call this once at the start. */
  checkpoint() {
    this.coalesceKey = '';
    this.undoStack.push(this.state.project);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.set({ canUndo: true, canRedo: false });
  }

  private coalesceKey = '';
  private coalesceAt = 0;
  /**
   * Checkpoint for repeated small edits (arrow-key nudges, a colour picker being dragged, a size
   * stepper): edits with the same key within a second share one undo step.
   */
  checkpointFor(key: string) {
    const now = performance.now();
    if (key && key === this.coalesceKey && now - this.coalesceAt < 1000) { this.coalesceAt = now; return; }
    this.checkpoint();
    this.coalesceKey = key;
    this.coalesceAt = now;
  }

  undo() {
    this.coalesceKey = '';
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.state.project);
    this.setProject(prev);
  }

  redo() {
    this.coalesceKey = '';
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.state.project);
    this.setProject(next);
  }

  private setProject(project: Project) {
    const sel = this.state.selectedClipId;
    const stillThere = sel && [...project.videoClips, ...project.audioClips, ...project.textClips].some((c) => c.id === sel);
    this.set({
      project,
      selectedClipId: stillThere ? sel : null,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    });
  }

  /** Mutates the project without a checkpoint (caller decides). */
  private edit(fn: (p: Project) => Project) {
    this.set({ project: fn(this.state.project) });
  }

  // ---- transport / view -------------------------------------------------
  setPlayhead(t: number) {
    this.set({ playhead: Number.isFinite(t) ? Math.max(0, t) : 0 });
  }
  setPlaying(playing: boolean) {
    if (playing !== this.state.playing) this.set({ playing });
  }
  setZoom(pps: number) {
    const s = this.state;
    this.set({ pixelsPerSecond: Math.min(MAX_ZOOM, Math.max(minZoomOf(s), pps)) });
  }
  /** Zoom so the whole project fits the visible timeline width. */
  fitZoom() {
    this.set({ pixelsPerSecond: fitZoomOf(this.state) });
  }
  /** Multiplies the zoom (e.g. 1.25 to zoom in, 0.8 to zoom out). */
  zoomBy(factor: number) {
    this.setZoom(zoomOf(this.state) * factor);
  }
  setViewportWidth(width: number) {
    if (Math.abs(width - this.state.viewportWidth) >= 1) this.set({ viewportWidth: width });
  }
  select(id: string | null) {
    this.set({ selectedClipId: id });
  }

  findClip(id: string | null): Clip | undefined {
    if (!id) return undefined;
    const p = this.state.project;
    return p.videoClips.find((c) => c.id === id) ?? p.audioClips.find((c) => c.id === id) ?? p.textClips.find((c) => c.id === id);
  }

  // ---- edits --------------------------------------------------------------
  addClips(clips: Clip[], name?: string) {
    if (!clips.length) return;
    this.checkpoint();
    this.edit((p) => ({
      ...p,
      name: p.videoClips.length === 0 && name ? name : p.name,
      videoClips: packVideo([...p.videoClips, ...clips.filter((c) => c.kind === 'video')]),
      audioClips: sortAudio([...p.audioClips, ...clips.filter((c) => c.kind === 'audio')]),
      textClips: sortAudio([...p.textClips, ...clips.filter((c) => c.kind === 'text')]),
    }));
  }

  /** Lowest text track that is free over [start, end) (new spots stack instead of hiding each other). */
  freeLane(start: number, end: number, except?: string): number {
    const busy = (lane: number) => this.state.project.textClips.some((c) => c.id !== except && (c.lane ?? 0) === lane && c.timelineStart < end - 1e-6 && clipEnd(c) > start + 1e-6);
    let lane = 0;
    while (lane < MAX_TEXT_LANES - 1 && busy(lane)) lane++;
    return lane;
  }

  /** Adds a text spot at the playhead, on the first free text track. */
  addText(preset: TextPreset = 'plain', extra: Partial<TextData> = {}): Clip {
    // Start one fade-length early so the new spot is fully visible at the playhead, where you're typing.
    const t = Math.max(0, this.state.playhead - 0.3);
    const content = extra.content ?? (preset === 'title' ? 'Your title' : preset === 'caption' ? 'Caption text' : preset === 'lowerThird' ? 'Name Surname\nRole or place' : 'Text');
    const duration = preset === 'caption' ? 3 : 4;
    const clip: Clip = {
      id: uid(), kind: 'text', sourceId: '', title: content.split('\n')[0], sourceDuration: TEXT_MAX, sourceStart: 0,
      duration, timelineStart: t, volume: 1, fadeIn: 0.3, fadeOut: 0.3, text: { ...extra, content, preset }, lane: this.freeLane(t, t + duration),
    };
    this.addClips([clip]);
    this.select(clip.id);
    return clip;
  }

  /** Copy of a text spot at the same time on the next free track, nudged down-right so both are visible. */
  duplicateText(id: string, at: { x: number; y: number }): Clip | null {
    const c = this.findClip(id);
    if (!c?.text) return null;
    const clip: Clip = {
      ...c, id: uid(), lane: this.freeLane(c.timelineStart, clipEnd(c)),
      text: { ...c.text, x: Math.min(1, at.x + 0.03), y: Math.min(1, at.y + 0.04) },
    };
    this.addClips([clip]);
    this.select(clip.id);
    return clip;
  }

  setText(id: string, patch: Partial<TextData>) {
    const c = this.findClip(id);
    if (!c?.text) return;
    const text = { ...c.text, ...patch };
    this.replaceClip({ ...c, text, title: text.content.split('\n')[0] || 'Text' });
  }

  setFade(origin: Clip, edge: 'in' | 'out', seconds: number) {
    const v = Math.max(0, Math.min(seconds, origin.duration - (edge === 'in' ? origin.fadeOut ?? 0 : origin.fadeIn ?? 0)));
    const r = Math.round(v * 20) / 20;
    this.replaceClip(edge === 'in' ? { ...origin, fadeIn: r || undefined } : { ...origin, fadeOut: r || undefined });
  }

  /** Cross-dissolve between a video clip and the one before it. */
  setTransition(id: string, seconds: number) {
    const list = this.state.project.videoClips;
    const i = list.findIndex((c) => c.id === id);
    if (i <= 0) return;
    const v = Math.max(0, Math.min(seconds, maxTransition(list[i - 1], list[i])));
    const r = Math.round(v * 20) / 20;
    this.edit((p) => ({ ...p, videoClips: packVideo(p.videoClips.map((c) => (c.id === id ? { ...c, transitionIn: r || undefined } : c))) }));
  }

  setDuckMusic(on: boolean) {
    this.checkpoint();
    this.edit((p) => ({ ...p, duckMusic: on }));
  }

  splitAtPlayhead(): boolean {
    const t = this.state.playhead;
    const selected = this.findClip(this.state.selectedClipId);
    const kind = selected?.kind ?? 'video';
    const list = listOf(this.state.project, kind);
    const clip = list.find((c) => t > c.timelineStart + MIN_CLIP && t < clipEnd(c) - MIN_CLIP);
    if (!clip) return false;
    const offset = t - clip.timelineStart;
    const left: Clip = { ...clip, duration: offset, fadeOut: undefined };
    const right: Clip = { ...clip, id: uid(), sourceStart: clip.sourceStart + offset, duration: clip.duration - offset, timelineStart: t, fadeIn: undefined, transitionIn: undefined };
    this.checkpoint();
    this.edit((p) => {
      const replace = (cs: Clip[]) => cs.flatMap((c) => (c.id === clip.id ? [left, right] : [c]));
      return withList(p, kind, replace(listOf(p, kind)));
    });
    this.set({ selectedClipId: right.id });
    return true;
  }

  /**
   * Deletes the selected clip. The video track is magnetic, so its gap always closes. On the audio and
   * text tracks a plain delete leaves the gap; ripple (Shift+Delete) pulls later clips on that track left.
   */
  deleteSelected(ripple = false) {
    const id = this.state.selectedClipId;
    const clip = this.findClip(id);
    if (!clip) return;
    this.checkpoint();
    this.edit((p) => {
      const rest = listOf(p, clip.kind).filter((c) => c.id !== clip.id);
      const sameTrack = (c: Clip) => clip.kind !== 'text' || (c.lane ?? 0) === (clip.lane ?? 0);
      const shifted = ripple && clip.kind !== 'video'
        ? rest.map((c) => (sameTrack(c) && c.timelineStart >= clip.timelineStart - 1e-6 ? { ...c, timelineStart: Math.max(0, c.timelineStart - clip.duration) } : c))
        : rest;
      return withList(p, clip.kind, shifted);
    });
    this.set({ selectedClipId: null });
  }

  /** Trim relative to the clip as it was when the drag began, so edits never drift. */
  trim(origin: Clip, edge: TrimEdge, delta: number) {
    let next: Clip;
    if (edge === 'start') {
      let lower = origin.kind === 'text' ? -Infinity : -origin.sourceStart;
      if (origin.kind !== 'video') lower = Math.max(lower, -origin.timelineStart);
      const d = Math.min(Math.max(delta, lower), origin.duration - MIN_CLIP);
      next = { ...origin, sourceStart: origin.kind === 'text' ? 0 : origin.sourceStart + d, duration: origin.duration - d, timelineStart: origin.timelineStart + d };
    } else {
      const room = origin.kind === 'text' ? TEXT_MAX : origin.sourceDuration - origin.sourceStart - origin.duration;
      const d = Math.min(Math.max(delta, MIN_CLIP - origin.duration), room);
      next = { ...origin, duration: origin.duration + d };
    }
    this.replaceClip(next);
  }

  /** Slide a music or text clip along its track (text can also change track: `lane`). */
  move(origin: Clip, delta: number, lane?: number) {
    if (origin.kind === 'video') return;
    const next: Clip = { ...origin, timelineStart: Math.max(0, origin.timelineStart + delta) };
    if (origin.kind === 'text' && lane !== undefined) next.lane = Math.max(0, Math.min(MAX_TEXT_LANES - 1, lane)) || undefined;
    this.replaceClip(next);
  }

  /**
   * Moves a video clip to position `index` on the magnetic video track (index among the other clips).
   * Cross-dissolves at the joins that change are removed, since they no longer join the same pictures.
   */
  moveVideo(id: string, index: number): boolean {
    const list = this.state.project.videoClips;
    const from = list.findIndex((c) => c.id === id);
    if (from < 0) return false;
    const rest = list.filter((c) => c.id !== id);
    const to = Math.max(0, Math.min(rest.length, index));
    if (to === from) return false;
    const touched = new Set([id, list[from + 1]?.id, rest[to]?.id]);
    const moved = [...rest.slice(0, to), list[from], ...rest.slice(to)]
      .map((c) => (touched.has(c.id) ? { ...c, transitionIn: undefined } : c));
    this.checkpoint();
    this.edit((p) => ({ ...p, videoClips: packVideo(moved) }));
    return true;
  }

  /** Replaces the whole project (open / restore / new). Clears undo history and the selection. */
  loadProject(project: Project) {
    this.undoStack = [];
    this.redoStack = [];
    this.coalesceKey = '';
    this.set({ project, selectedClipId: null, playhead: 0, playing: false, canUndo: false, canRedo: false });
  }

  renameProject(name: string) {
    this.checkpoint();
    this.edit((p) => ({ ...p, name }));
  }

  setClipVolume(id: string, volume: number) {
    const c = this.findClip(id);
    if (c) this.replaceClip({ ...c, volume });
  }

  private replaceClip(next: Clip) {
    this.edit((p) =>
      withList(p, next.kind, listOf(p, next.kind).map((c) => (c.id === next.id ? next : c))),
    );
  }

  /** A video clip's own lighting: a patch (starting from the project's lighting), or null to go back to it. */
  setClipAdjustments(id: string, a: Partial<Adjustments> | null) {
    const c = this.findClip(id);
    if (!c || c.kind !== 'video') return;
    this.replaceClip({ ...c, adjustments: a ? { ...(c.adjustments ?? this.state.project.adjustments), ...a } : undefined });
  }

  setAdjustments(a: Partial<Adjustments>) {
    this.edit((p) => ({ ...p, adjustments: { ...p.adjustments, ...a } }));
  }
}

const TEXT_MAX = 24 * 3600;
export const MAX_TEXT_LANES = 6;

export function listOf(p: Project, kind: ClipKind): Clip[] {
  return kind === 'video' ? p.videoClips : kind === 'audio' ? p.audioClips : p.textClips;
}
/** Replaces one track's clips, re-packing (video) or re-sorting (audio, text). */
export function withList(p: Project, kind: ClipKind, clips: Clip[]): Project {
  if (kind === 'video') return { ...p, videoClips: packVideo(clips) };
  if (kind === 'audio') return { ...p, audioClips: sortAudio(clips) };
  return { ...p, textClips: sortAudio(clips) };
}

export const MAX_ZOOM = 400;
const DEFAULT_MIN_ZOOM = 8;
const FIT_PADDING = 24; // px left free at the right edge when fitting

/** Pixels per second at which the whole project fills the visible timeline. */
export function fitZoomOf(s: EditorState): number {
  const d = projectDuration(s.project);
  if (d <= 0) return 60;
  return Math.min(MAX_ZOOM, Math.max(0.01, (s.viewportWidth - FIT_PADDING) / d));
}

/** Minimum zoom follows the project length: you can zoom out until the whole project fits, no further. */
export function minZoomOf(s: EditorState): number {
  return projectDuration(s.project) > 0 ? fitZoomOf(s) : DEFAULT_MIN_ZOOM;
}

/** Effective zoom: the requested zoom clamped to the current [min, max]. */
export function zoomOf(s: EditorState): number {
  return Math.min(MAX_ZOOM, Math.max(minZoomOf(s), s.pixelsPerSecond));
}

export const emptyProject = (): Project => ({
  name: 'Untitled', videoClips: [], audioClips: [], textClips: [], adjustments: { ...NEUTRAL_ADJUSTMENTS }, duckMusic: false,
});

export const store = new EditorStore();

/** Subscribe a component to a slice of the store. */
export function useStore<T>(select: (s: EditorState) => T): T {
  const [value, setValue] = useState(() => select(store.get()));
  useEffect(() => {
    const update = () => setValue(() => select(store.get()));
    update();
    return store.subscribe(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return value;
}
