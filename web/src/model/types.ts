/** All times are in seconds. */
export type ClipKind = 'video' | 'audio' | 'text';

/** Starting styles. 'lowerThird' is legacy (projects made before the style bar); it still renders. */
export type TextPreset = 'plain' | 'title' | 'caption' | 'lowerThird';
export type FontId = 'sans' | 'serif' | 'mono' | 'montserrat' | 'playfair' | 'bebas';
export type TextAlign = 'left' | 'center' | 'right';
export interface TextBox {
  color: string;
  /** 0..1 */
  opacity: number;
  /** Padding and corner radius as a fraction of the font size. */
  pad: number;
  radius: number;
}
export interface TextOutline {
  color: string;
  /** Stroke width as a fraction of the font size. */
  width: number;
}
export interface TextData {
  content: string;
  preset: TextPreset;
  /** Centre of the text box in the frame, 0..1 of width/height. Unset = the preset's default spot. */
  x?: number;
  y?: number;
  /** Degrees, clockwise. */
  rotation?: number;
  /** Legacy size multiplier from the first drag/resize build; folded into size/width when read. */
  scale?: number;
  // Style. Anything unset falls back to the preset's value (see textStyle.ts).
  font?: FontId;
  /** Font size in % of the frame height. */
  size?: number;
  weight?: number;
  color?: string;
  align?: TextAlign;
  /** Wrap width as a fraction of the frame width; unset = fit the text (up to 84 %). */
  width?: number;
  /** Background box; null = none. */
  box?: TextBox | null;
  /** Outline; null = none. */
  outline?: TextOutline | null;
  shadow?: boolean;
}

export interface Clip {
  id: string;
  kind: ClipKind;
  /** Key into the media registry (the imported File). */
  sourceId: string;
  title: string;
  /** Full length of the source file (upper bound for trimming). */
  sourceDuration: number;
  /** In-point inside the source. */
  sourceStart: number;
  /** Length of the used part of the source. */
  duration: number;
  /** Position on the timeline. Video clips are packed back to back; audio clips sit anywhere. */
  timelineStart: number;
  /** 0..1 */
  volume: number;
  /** Fade in/out lengths in seconds: video to/from black, audio to/from silence, text to/from transparent. */
  fadeIn?: number;
  fadeOut?: number;
  /** Video only: cross-dissolve length from the previous clip (the clips overlap by this much). */
  transitionIn?: number;
  /** Video only: this clip's own lighting, used instead of the project's. Unset = the project's lighting. */
  adjustments?: Adjustments;
  /** Text clips only. */
  text?: TextData;
  /** Text clips only: stacked text track (0 = bottom layer). Spots on higher tracks draw on top. */
  lane?: number;
}

export interface Adjustments {
  /** EV stops, -2..2 */
  exposure: number;
  /** -0.5..0.5 */
  brightness: number;
  /** 0.5..1.5 */
  contrast: number;
  /** 0..2 */
  saturation: number;
}

export const NEUTRAL_ADJUSTMENTS: Adjustments = { exposure: 0, brightness: 0, contrast: 1, saturation: 1 };

export interface Project {
  name: string;
  videoClips: Clip[];
  audioClips: Clip[];
  /** Titles, lower thirds and captions, drawn over the video. */
  textClips: Clip[];
  adjustments: Adjustments;
  /** Lower the music while someone speaks in the video clips. */
  duckMusic: boolean;
}

export const MIN_CLIP = 0.1;

/** The lighting a video clip is drawn with: its own if it has any, else the whole project's. */
export const lightingOf = (p: Project, c: Clip): Adjustments => c.adjustments ?? p.adjustments;

export const clipEnd = (c: Clip) => c.timelineStart + c.duration;

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of p.videoClips) d = Math.max(d, clipEnd(c));
  for (const c of p.audioClips) d = Math.max(d, clipEnd(c));
  for (const c of p.textClips) d = Math.max(d, clipEnd(c));
  return d;
}

export function videoDuration(p: Project): number {
  return p.videoClips.reduce((d, c) => Math.max(d, clipEnd(c)), 0);
}

/** Longest cross-dissolve allowed between two clips: half of the shorter one. */
export const maxTransition = (prev: Clip, next: Clip) => Math.max(0, Math.min(prev.duration, next.duration) / 2 - 0.05);

/**
 * Video track is magnetic: clips sit back to back in array order. A clip with a cross-dissolve
 * (transitionIn) starts that much before the previous clip ends, so the two overlap.
 */
export function packVideo(clips: Clip[]): Clip[] {
  let t = 0;
  let prev: Clip | null = null;
  return clips.map((c) => {
    const tr = prev ? Math.min(c.transitionIn ?? 0, maxTransition(prev, c)) : 0;
    const start = Math.max(0, t - tr);
    const next: Clip = { ...c, timelineStart: start, transitionIn: tr > 0.01 ? tr : undefined };
    t = start + c.duration;
    prev = next;
    return next;
  });
}

/** Clamps fades so fade-in + fade-out never exceed the clip. */
export function fadesOf(c: Clip): { fadeIn: number; fadeOut: number } {
  let fi = Math.max(0, c.fadeIn ?? 0);
  let fo = Math.max(0, c.fadeOut ?? 0);
  const total = fi + fo;
  if (total > c.duration && total > 0) { fi *= c.duration / total; fo *= c.duration / total; }
  return { fadeIn: fi, fadeOut: fo };
}

/** 0..1 fade multiplier for a clip at timeline time t. */
export function fadeAt(c: Clip, t: number): number {
  const { fadeIn, fadeOut } = fadesOf(c);
  const a = t - c.timelineStart;
  const b = clipEnd(c) - t;
  let g = 1;
  if (fadeIn > 0) g = Math.min(g, a / fadeIn);
  if (fadeOut > 0) g = Math.min(g, b / fadeOut);
  return Math.max(0, Math.min(1, g));
}

export const sortAudio = (clips: Clip[]) => [...clips].sort((a, b) => a.timelineStart - b.timelineStart);

export const uid = () =>
  (globalThis.crypto && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

export function timecode(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s - h * 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  const sec = rest.toFixed(1).padStart(4, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}

/** Short ruler label: 0:05, 1:30, 1:02:00. */
export function rulerLabel(seconds: number): string {
  const s = Math.round(seconds * 10) / 10;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s - h * 3600) / 60);
  const r = s - h * 3600 - m * 60;
  const sec = Number.isInteger(r) ? String(r).padStart(2, '0') : r.toFixed(1).padStart(4, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * Video clips' sound follows their cross-dissolves: a clip fades its audio in over its own transition and
 * out over the next clip's. Returns copies with the effective audio fades.
 */
export function videoAudioFades(clips: Clip[]): Clip[] {
  return clips.map((c, i) => ({
    ...c,
    fadeIn: Math.max(c.fadeIn ?? 0, c.transitionIn ?? 0),
    fadeOut: Math.max(c.fadeOut ?? 0, clips[i + 1]?.transitionIn ?? 0),
  }));
}
