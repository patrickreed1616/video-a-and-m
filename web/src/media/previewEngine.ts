import { store } from '../model/store';
import { type Clip, type TextData, clipEnd, fadeAt, lightingOf, projectDuration, videoAudioFades } from '../model/types';
import { duckingPreview } from './ducking';
import { GLFilterRenderer } from './glFilter';
import { getMedia } from './registry';
import { drawTextClips } from './textRender';
import { onFontLoaded } from './fonts';

const DRIFT = 0.25; // seconds of allowed drift between timeline clock and a media element
const PREVIEW_MAX_W = 1280;

/**
 * Plays the timeline with plain <video>/<audio> elements (hardware decoding, low CPU). Each animation
 * frame the active video frame(s) go through the WebGL lighting filter (with fades and cross-dissolves)
 * on an offscreen canvas, which is copied to the visible 2D canvas and the text clips are drawn on top,
 * using the same text renderer as the export.
 */
export class PreviewEngine {
  private renderer: GLFilterRenderer | null = null;
  private view: CanvasRenderingContext2D | null = null;
  private videos = new Map<string, HTMLVideoElement>(); // by clip id (two clips may dissolve from one file)
  private audios = new Map<string, HTMLAudioElement>(); // by clip id
  private activeKey = '';
  private raf = 0;
  private clockStart = 0;
  private needsDraw = true;
  /** Live text data for the clip being dragged on screen (not in the store until pointerup). */
  private textDirty = false;
  private liveText = new Map<string, TextData>();

  /** Redraws the preview with uncommitted text for one spot (drag or inline typing); null ends it. */
  setLiveText(id: string, text: TextData | null) {
    if (text) this.liveText.set(id, text); else this.liveText.delete(id);
    this.textDirty = true; // only the text layer changes: reuse the filtered video frame
  }
  /** Redraw just the text layer (e.g. a web font finished loading). */
  redrawText() { this.textDirty = true; }
  /** The preview's frame size in px (the project's output resolution). */
  frameSize() {
    const c = this.view?.canvas;
    return c && c.width ? { W: c.width, H: c.height } : { W: 1920, H: 1080 };
  }

  attach(canvas: HTMLCanvasElement) {
    const gl = document.createElement('canvas');
    this.renderer = new GLFilterRenderer(gl, true);
    this.renderer.resize(1280, 720);
    this.view = canvas.getContext('2d');
    canvas.width = 1280;
    canvas.height = 720;
    onFontLoaded(() => { this.textDirty = true; });
    store.subscribe(() => {
      this.needsDraw = true;
      duckingPreview.update(store.get().project);
      if (!store.get().playing) this.syncPaused();
    });
    const loop = () => {
      this.tick();
      this.raf = requestAnimationFrame(loop);
    };
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(loop);
  }

  play() {
    const s = store.get();
    const dur = projectDuration(s.project);
    if (dur <= 0) return;
    if (s.playhead >= dur - 0.05) store.setPlayhead(0);
    this.clockStart = performance.now() - store.get().playhead * 1000;
    store.setPlaying(true);
  }

  pause() {
    store.setPlaying(false);
    this.videos.forEach((v) => v.pause());
    this.audios.forEach((a) => a.pause());
  }

  toggle() {
    if (store.get().playing) this.pause();
    else this.play();
  }

  seek(t: number) {
    const dur = projectDuration(store.get().project);
    store.setPlayhead(Math.min(Math.max(0, t), dur));
    if (store.get().playing) this.clockStart = performance.now() - store.get().playhead * 1000;
  }

  private videoFor(clip: Clip): HTMLVideoElement | null {
    let v = this.videos.get(clip.id);
    if (!v) {
      const m = getMedia(clip.sourceId);
      if (!m) return null;
      v = document.createElement('video');
      v.src = m.url;
      v.preload = 'auto';
      v.playsInline = true;
      v.crossOrigin = 'anonymous';
      v.addEventListener('seeked', () => (this.needsDraw = true));
      v.addEventListener('loadeddata', () => (this.needsDraw = true));
      this.videos.set(clip.id, v);
    }
    return v;
  }

  private audioFor(clip: Clip): HTMLAudioElement | null {
    let a = this.audios.get(clip.id);
    if (!a) {
      const m = getMedia(clip.sourceId);
      if (!m) return null;
      a = new Audio(m.url);
      a.preload = 'auto';
      this.audios.set(clip.id, a);
    }
    return a;
  }

  /** Video clips visible at t: one, or two during a cross-dissolve (outgoing first). */
  private activeClips(t: number): Clip[] {
    return store.get().project.videoClips.filter((c) => t >= c.timelineStart && t < clipEnd(c)).slice(-2);
  }

  /** While paused: park the active elements on the right frame. */
  private syncPaused() {
    const t = store.get().playhead;
    for (const clip of this.activeClips(t)) {
      const v = this.videoFor(clip);
      if (!v) continue;
      const want = clip.sourceStart + (t - clip.timelineStart);
      if (Math.abs(v.currentTime - want) > 1 / 60) v.currentTime = want;
    }
  }

  private tick() {
    const r = this.renderer;
    const view = this.view;
    if (!r || !view) return;
    const s = store.get();
    const p = s.project;
    const dur = projectDuration(p);

    let t = s.playhead;
    if (s.playing) {
      t = (performance.now() - this.clockStart) / 1000;
      if (t >= dur) {
        this.pause();
        store.setPlayhead(dur);
        return;
      }
      store.setPlayhead(t);
    }

    // Preview follows the first clip's aspect ratio.
    const first = p.videoClips[0] && getMedia(p.videoClips[0].sourceId);
    if (first && first.width && first.height) {
      const w = Math.min(PREVIEW_MAX_W, first.width);
      const h = Math.round((w * first.height) / first.width);
      if (r.resize(Math.round(w), h)) this.needsDraw = true;
      if (view.canvas.width !== r.canvas.width || view.canvas.height !== r.canvas.height) {
        view.canvas.width = r.canvas.width;
        view.canvas.height = r.canvas.height;
        this.needsDraw = true;
      }
    }

    // ---- video (+ its own sound)
    const active = this.activeClips(t);
    const audioFades = new Map(videoAudioFades(p.videoClips).map((c) => [c.id, c]));
    const els = active.map((c) => this.videoFor(c));
    if (s.playing) {
      for (const [, el] of this.videos) if (!els.includes(el) && !el.paused) el.pause();
      active.forEach((clip, i) => {
        const v = els[i];
        if (!v) return;
        const want = clip.sourceStart + (t - clip.timelineStart);
        if (Math.abs(v.currentTime - want) > DRIFT) v.currentTime = want;
        v.volume = Math.max(0, Math.min(1, clip.volume * fadeAt(audioFades.get(clip.id) ?? clip, t)));
        if (v.paused) v.play().catch(() => {});
      });
    }
    const key = active.map((c) => c.id).join('|');
    if (key !== this.activeKey) this.needsDraw = true;
    this.activeKey = key;

    if (s.playing || this.needsDraw) {
      let drew = false;
      active.forEach((clip, i) => {
        const v = els[i];
        if (!v || v.readyState < 2) return;
        const dissolving = i > 0 && clip.transitionIn;
        const alpha = dissolving && drew ? Math.min(1, (t - clip.timelineStart) / clip.transitionIn!) : 1;
        r.draw(v, lightingOf(p, clip), { fade: fadeAt(clip, t), alpha });
        drew = true;
      });
      if (!drew) r.clear();
      this.needsDraw = false;
      this.textDirty = true;
    }
    if (this.textDirty) {
      view.drawImage(r.canvas as HTMLCanvasElement, 0, 0);
      drawTextClips(view, view.canvas.width, view.canvas.height, p.textClips, t, { live: this.liveText });
      this.textDirty = false;
    }

    // ---- music
    const duck = p.duckMusic ? duckingPreview.gainAt(t) : 1;
    const live = new Set<string>();
    for (const c of p.audioClips) {
      live.add(c.id);
      const a = this.audioFor(c);
      if (!a) continue;
      const inside = s.playing && t >= c.timelineStart && t < clipEnd(c);
      if (!inside) {
        if (!a.paused) a.pause();
        continue;
      }
      const want = c.sourceStart + (t - c.timelineStart);
      if (Math.abs(a.currentTime - want) > DRIFT) a.currentTime = want;
      a.volume = Math.max(0, Math.min(1, c.volume * fadeAt(c, t) * duck));
      if (a.paused) a.play().catch(() => {});
    }
    for (const [id, a] of this.audios) {
      if (!live.has(id)) {
        a.pause();
        this.audios.delete(id);
      }
    }
    const liveVideo = new Set(p.videoClips.map((c) => c.id));
    for (const [id, v] of this.videos) {
      if (!liveVideo.has(id)) {
        v.pause();
        v.removeAttribute('src');
        this.videos.delete(id);
      }
    }
  }
}

export const preview = new PreviewEngine();
