import { useEffect, useRef, useState } from 'preact/hooks';
import { addMusic, dropItems, importFiles } from '../actions';
import { preview } from '../media/previewEngine';
import { thumbnail } from '../media/thumbnails';
import { drawWaveform, peaksFor } from '../media/waveform';
import { getMedia } from '../media/registry';
import { MAX_TEXT_LANES, type TrimEdge, store, useStore, zoomOf } from '../model/store';
import { requestTextEdit } from '../media/textActions';
import { type Clip, type ClipKind, clipEnd, fadesOf, maxTransition, projectDuration, rulerLabel, timecode } from '../model/types';
import { Icon } from './Icon';
import { MUSIC_DRAG_TYPE, music } from '../music/musicLibrary';
import { rafCoalesce } from '../util/rafCoalesce';

const TEXT_H = 32; // per text track
const VIDEO_H = 72;
const AUDIO_H = 56;
const RULER_H = 24;
/** Preact 11 no longer appends "px" to numeric style values. */
const px = (n: number) => `${n}px`;

/** Converts a pointer x to timeline seconds using the scrolling content element. */
function timeAt(content: HTMLElement, clientX: number, pps: number) {
  return Math.max(0, (clientX - content.getBoundingClientRect().left) / pps);
}

export function Timeline() {
  const pps = useStore(zoomOf);
  const duration = useStore((s) => projectDuration(s.project));
  const playhead = useStore((s) => s.playhead);
  const viewport = useStore((s) => s.viewportWidth);
  // Stacked text tracks: the highest one in use plus one empty track on top to drag onto. This doesn't
  // depend on the selection, so selecting a spot never resizes the editor mid-gesture.
  const lanes = useStore((s) => {
    if (!s.project.textClips.length) return 1;
    const top = s.project.textClips.reduce((m, c) => Math.max(m, c.lane ?? 0), 0);
    return Math.min(MAX_TEXT_LANES, top + 2);
  });
  const laneList = Array.from({ length: lanes }, (_, i) => lanes - 1 - i); // top row = highest track
  const content = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Always at least one screen wide; a little tail room past the end of the project.
  const width = Math.max(viewport, duration * pps + 160);

  // Measure the visible track area so "fit" and the minimum zoom match the window.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => store.setViewportWidth(el.clientWidth));
    ro.observe(el);
    store.setViewportWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Ctrl/⌘ + wheel, or a trackpad pinch, zooms around the pointer.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const before = zoomOf(store.get());
      const x = e.clientX - el.getBoundingClientRect().left;
      const t = (el.scrollLeft + x) / before;
      store.zoomBy(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.002)));
      const after = zoomOf(store.get());
      requestAnimationFrame(() => { el.scrollLeft = Math.max(0, t * after - x); });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Keep the playhead in view when zooming; snap to the start when everything fits.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (duration * pps <= el.clientWidth) el.scrollLeft = 0;
    else {
      const x = store.get().playhead * pps;
      if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, x - el.clientWidth / 2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pps]);

  const scrub = (e: PointerEvent) => {
    const el = content.current;
    if (!el) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (store.get().playing) preview.pause();
    preview.seek(timeAt(el, e.clientX, pps));
  };
  const scrubFrame = useRef(rafCoalesce()).current;
  const scrubMove = (e: PointerEvent) => {
    if (!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId) || !content.current) return;
    const el = content.current;
    const x = e.clientX;
    scrubFrame.schedule(() => preview.seek(timeAt(el, x, pps)));
  };

  return (
    <section class="timeline" aria-label="Timeline" style={{ height: px(216 - 36 + lanes * TEXT_H) }}>
      <div class="track-headers">
        <div class="track-header-spacer" style={{ height: px(RULER_H) }} />
        {laneList.map((lane) => (
          <div key={lane} class="track-header text-lane" style={{ height: px(TEXT_H) }}><Icon name="text" size={14} /><span>{lane ? `Text ${lane + 1}` : 'Text'}</span></div>
        ))}
        <div class="track-header" style={{ height: px(VIDEO_H) }}><Icon name="film" size={14} /><span>Video</span></div>
        <div class="track-header" style={{ height: px(AUDIO_H) }}><Icon name="music" size={14} /><span>Audio</span></div>
      </div>
      <div class="scroller" ref={scroller}>
        <div class="timeline-content" ref={content} style={{ width: px(width) }}>
          <Ruler pps={pps} width={width} onPointerDown={scrub} onPointerMove={scrubMove} />
          <TrackRow kind="text" lanes={lanes} height={TEXT_H * lanes} content={content} onScrub={scrub} onScrubMove={scrubMove} />
          <TrackRow kind="video" height={VIDEO_H} content={content} onScrub={scrub} onScrubMove={scrubMove} />
          <TrackRow kind="audio" height={AUDIO_H} content={content} onScrub={scrub} onScrubMove={scrubMove} />
          {duration > 0 && <div class="project-end" style={{ left: px(duration * pps) }} />}
          <div class="playhead" style={{ transform: `translateX(${px(playhead * pps)})` }} />
        </div>
      </div>
    </section>
  );
}

/** Label spacing grows with zoom-out so labels stay >= ~72 px apart. */
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
function rulerStep(pps: number) {
  return STEPS.find((s) => s * pps >= 72) ?? 7200;
}

function Ruler({ pps, width, onPointerDown, onPointerMove }: { pps: number; width: number; onPointerDown: (e: PointerEvent) => void; onPointerMove: (e: PointerEvent) => void }) {
  const every = rulerStep(pps);
  const minor = every / (every >= 10 && every % 5 === 0 ? 5 : 2);
  const labels: number[] = [];
  for (let i = 0; i * every * pps < width; i++) labels.push(i * every);
  return (
    <div class="ruler" style={{ height: px(RULER_H), '--minor': px(minor * pps), '--major': px(every * pps) }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}>
      {labels.map((t) => (
        <span key={t} class="ruler-label" style={{ left: px(t * pps) }}>{rulerLabel(t)}</span>
      ))}
    </div>
  );
}

interface RowProps {
  kind: ClipKind;
  /** Text: number of stacked text tracks drawn in this row (clips are offset by lane, so dragging between tracks never remounts them). */
  lanes?: number;
  height: number;
  content: { current: HTMLDivElement | null };
  onScrub: (e: PointerEvent) => void;
  onScrubMove: (e: PointerEvent) => void;
}

function TrackRow({ kind, lanes = 1, height, content, onScrub, onScrubMove }: RowProps) {
  const clips = useStore((s) => (kind === 'video' ? s.project.videoClips : kind === 'audio' ? s.project.audioClips : s.project.textClips));
  const pps = useStore(zoomOf);
  const [over, setOver] = useState(false);

  const onDragOver = (e: DragEvent) => {
    const types = e.dataTransfer?.types ?? [];
    if (kind !== 'text' && (types.includes(MUSIC_DRAG_TYPE) || types.includes('Files'))) {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setOver(true);
    }
  };
  const onDrop = (e: DragEvent) => {
    setOver(false);
    if (!content.current || !e.dataTransfer) return;
    e.preventDefault();
    e.stopPropagation();
    const t = timeAt(content.current, e.clientX, pps);
    const id = e.dataTransfer.getData(MUSIC_DRAG_TYPE);
    if (id) {
      const track = music.track(id);
      if (track) addMusic(track, t);
      return;
    }
    if (e.dataTransfer.files.length) dropItems(e.dataTransfer).then((items) => importFiles(items, t));
  };
  // Video clips: where a clip being dragged would land (x of the insertion marker), or null.
  const [insertAt, setInsertAt] = useState<number | null>(null);

  return (
    <div class={`track-row ${kind} ${over ? 'drop-over' : ''}`} style={{ height: px(height), '--lane-h': px(TEXT_H) }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) { store.select(null); onScrub(e); } }}
      onPointerMove={onScrubMove}
      onDragOver={onDragOver} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      {clips.length === 0 && (
        <span class="row-hint">{kind === 'video' ? 'Drop video clips here' : kind === 'audio' ? 'Drag music here from the library →' : 'Text spots: Text in the toolbar, or double-click the picture'}</span>
      )}
      {clips.map((c) => kind === 'text'
        ? <ClipBlock key={c.id} clip={c} pps={pps} height={TEXT_H - 8} top={(lanes - 1 - Math.min(lanes - 1, c.lane ?? 0)) * TEXT_H + 4} />
        : <ClipBlock key={c.id} clip={c} pps={pps} height={height - 10} onInsertHint={kind === 'video' ? setInsertAt : undefined} />)}
      {insertAt !== null && <div class="insert-marker" style={{ left: px(insertAt) }} />}
      {kind === 'video' && clips.slice(1).map((c, i) => <JoinHandle key={`j-${c.id}`} prev={clips[i]} clip={c} pps={pps} />)}
    </div>
  );
}

/**
 * Where a video clip dragged by dx px would go: its index among the other clips (by the dragged clip's
 * centre against theirs) and the x of the join it would drop into.
 */
function reorderTarget(clip: Clip, dx: number, pps: number): { index: number; x: number } {
  const others = store.get().project.videoClips.filter((c) => c.id !== clip.id);
  const centre = clip.timelineStart + clip.duration / 2 + dx / pps;
  let index = 0;
  while (index < others.length && others[index].timelineStart + others[index].duration / 2 < centre) index++;
  const t = index < others.length ? others[index].timelineStart : others.length ? clipEnd(others[others.length - 1]) : 0;
  return { index, x: t * pps };
}

function ClipBlock({ clip, pps, height, top, onInsertHint }: { clip: Clip; pps: number; height: number; top?: number; onInsertHint?: (x: number | null) => void }) {
  const selected = useStore((s) => s.selectedClipId === clip.id);
  const drag = useRef<{ origin: Clip; x: number; y: number; mode: TrimEdge | 'move' | 'fadeIn' | 'fadeOut'; started: boolean; dx?: number } | null>(null);
  const [lift, setLift] = useState(0); // video reorder: how far the clip follows the pointer, in px
  const width = Math.max(clip.duration * pps, 6);
  const frame = useRef(rafCoalesce()).current;

  const begin = (e: PointerEvent, mode: TrimEdge | 'move' | 'fadeIn' | 'fadeOut') => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    store.select(clip.id);
    drag.current = { origin: clip, x: e.clientX, y: e.clientY, mode, started: false };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.started) {
      if (Math.abs(dx) < 3 && (clip.kind !== 'text' || Math.abs(dy) < 6)) return;
      d.started = true;
      // Video clips don't slide (magnetic track): dragging one reorders it, committed on release.
      if (!(d.mode === 'move' && clip.kind === 'video')) store.checkpoint();
    }
    if (d.mode === 'move' && clip.kind === 'video') {
      d.dx = dx;
      frame.schedule(() => { setLift(dx); onInsertHint?.(reorderTarget(d.origin, dx, pps).x); });
      return;
    }
    frame.schedule(() => {
      if (d.mode === 'move') store.move(d.origin, dx / pps, clip.kind === 'text' ? (d.origin.lane ?? 0) - Math.round(dy / TEXT_H) : undefined);
      else if (d.mode === 'fadeIn') store.setFade(d.origin, 'in', (d.origin.fadeIn ?? 0) + dx / pps);
      else if (d.mode === 'fadeOut') store.setFade(d.origin, 'out', (d.origin.fadeOut ?? 0) - dx / pps);
      else store.trim(d.origin, d.mode, dx / pps);
    });
  };
  const end = (e: PointerEvent) => {
    frame.flush();
    const d = drag.current;
    drag.current = null;
    if (d?.started && d.mode === 'move' && clip.kind === 'video') {
      setLift(0);
      onInsertHint?.(null);
      if (e.type !== 'pointercancel') store.moveVideo(clip.id, reorderTarget(d.origin, d.dx ?? 0, pps).index);
      return;
    }
    // A plain click on a clip (no drag) also moves the playhead there.
    if (d && !d.started && d.mode === 'move') {
      const contentEl = (e.currentTarget as HTMLElement).closest('.timeline-content') as HTMLElement | null;
      if (contentEl) preview.seek(timeAt(contentEl, e.clientX, pps));
    }
  };

  const { fadeIn, fadeOut } = fadesOf(clip);
  const fadeHandle = (edge: 'fadeIn' | 'fadeOut') => (
    <span class={`fade-handle ${edge === 'fadeIn' ? 'in' : 'out'}`} data-fade={edge}
      style={edge === 'fadeIn' ? { left: px(Math.min(width - 6, fadeIn * pps)) } : { right: px(Math.min(width - 6, fadeOut * pps)) }}
      title={`${edge === 'fadeIn' ? 'Fade in' : 'Fade out'}: ${(edge === 'fadeIn' ? fadeIn : fadeOut).toFixed(1)} s (drag)`}
      onPointerDown={(e) => begin(e, edge)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
  );
  return (
    <div class={`clip ${clip.kind} ${selected ? 'selected' : ''} ${lift ? 'lifted' : ''} ${clip.text ? `preset-${clip.text.preset}` : ''}`} data-clip={clip.id}
      style={{ left: px(clip.timelineStart * pps), width: px(width), height: px(height), top: top === undefined ? undefined : px(top), transform: lift ? `translate(${px(lift)}, -4px)` : undefined }}
      title={`${clip.title} · ${timecode(clip.duration)}${clip.kind === 'video' ? ' · drag to reorder' : ''}`}
      onPointerDown={(e) => begin(e, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
      onDblClick={() => { if (clip.kind === 'text') requestTextEdit(clip.id); }}>
      {clip.kind === 'video' && <Thumbs clip={clip} width={width} />}
      {clip.kind !== 'text' && <Waveform clip={clip} width={width} />}
      {clip.adjustments && width > 40 && <span class="clip-badge" title="This clip has its own lighting"><Icon name="sun" size={12} /></span>}
      <span class="clip-title">{clip.kind === 'text' ? clip.text?.content.replace(/\n/g, ' · ') : clip.title}</span>
      {fadeIn > 0 && <span class="fade-ramp in" style={{ width: px(fadeIn * pps) }} />}
      {fadeOut > 0 && <span class="fade-ramp out" style={{ width: px(fadeOut * pps) }} />}
      {fadeHandle('fadeIn')}
      {fadeHandle('fadeOut')}
      <span class="handle start" onPointerDown={(e) => begin(e, 'start')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
      <span class="handle end" onPointerDown={(e) => begin(e, 'end')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
    </div>
  );
}

/**
 * Cross-dissolve control at a join between two video clips: drag the diamond right to lengthen the
 * dissolve (the clips overlap by that much), left to shorten it, all the way back to a hard cut.
 */
function JoinHandle({ prev, clip, pps }: { prev: Clip; clip: Clip; pps: number }) {
  const drag = useRef<{ x: number; origin: number; started: boolean } | null>(null);
  const frame = useRef(rafCoalesce()).current;
  const tr = clip.transitionIn ?? 0;
  const max = maxTransition(prev, clip);
  return (
    <div class={`join ${tr > 0 ? 'has-xfade' : ''}`} style={{ left: px(clip.timelineStart * pps), width: px(tr * pps) }}>
      {tr > 0 && <span class="xfade-band" title={`Cross-dissolve ${tr.toFixed(2)} s`} />}
      <span class="join-handle" role="slider" aria-label="Cross-dissolve length" aria-valuemin={0} aria-valuemax={max} aria-valuenow={tr}
        title={tr > 0 ? `Cross-dissolve ${tr.toFixed(2)} s. Drag to change, double-click to remove` : 'Drag right to add a cross-dissolve'}
        onDblClick={(e) => { e.stopPropagation(); store.checkpoint(); store.setTransition(clip.id, 0); }}
        onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, origin: tr, started: false }; }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          if (!d.started) { if (Math.abs(dx) < 3) return; d.started = true; store.checkpoint(); }
          frame.schedule(() => store.setTransition(clip.id, d.origin + dx / pps));
        }}
        onPointerUp={() => { frame.flush(); drag.current = null; }} onPointerCancel={() => { frame.flush(); drag.current = null; }} />
    </div>
  );
}

function Thumbs({ clip, width }: { clip: Clip; width: number }) {
  const count = Math.max(1, Math.min(24, Math.ceil(width / 96)));
  const [urls, setUrls] = useState<(string | null)[]>([]);
  const key = `${clip.sourceId}|${Math.round(clip.sourceStart * 2)}|${Math.round(clip.duration * 2)}|${count}`;
  useEffect(() => {
    let live = true;
    const times = Array.from({ length: count }, (_, i) => clip.sourceStart + (clip.duration * (i + 0.5)) / count);
    Promise.all(times.map((t) => thumbnail(clip.sourceId, t))).then((u) => live && setUrls(u));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (
    <div class="thumbs">
      {urls.map((u, i) => (u ? <img key={i} src={u} alt="" draggable={false} /> : <span key={i} />))}
    </div>
  );
}

const MAX_WAVE_PX = 8192; // canvas limit; wider clips are drawn at this resolution and stretched

/** The clip's sound as a waveform (full height on music clips, a band along the bottom of video clips). */
function Waveform({ clip, width }: { clip: Clip; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Float32Array | null>(null);
  const hasAudio = !!getMedia(clip.sourceId)?.hasAudio;
  useEffect(() => {
    let live = true;
    setPeaks(null);
    if (hasAudio) peaksFor(clip.sourceId).then((p) => live && setPeaks(p));
    return () => { live = false; };
  }, [clip.sourceId, hasAudio]);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !peaks) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.max(1, Math.min(MAX_WAVE_PX, Math.round(width * dpr)));
    c.height = Math.max(1, Math.round(c.clientHeight * dpr));
    drawWaveform(c, peaks, clip.sourceStart, clip.duration, clip.volume, clip.kind === 'audio' ? 'rgba(210, 255, 248, 0.7)' : 'rgba(255, 255, 255, 0.85)');
  }, [peaks, width, clip.sourceStart, clip.duration, clip.volume, clip.kind]);
  if (!hasAudio) return null;
  return <canvas ref={canvas} class={`waveform ${clip.kind}`} aria-hidden="true" />;
}
