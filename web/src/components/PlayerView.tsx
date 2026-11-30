import { useEffect, useRef, useState } from 'preact/hooks';
import { preview } from '../media/previewEngine';
import { store, useStore } from '../model/store';
import { projectDuration, timecode } from '../model/types';
import { Icon } from './Icon';
import { TextOverlay } from './TextOverlay';
import { editState, requestTextEdit } from '../media/textActions';

export function PlayerView({ onImport }: { onImport: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const empty = useStore((s) => s.project.videoClips.length === 0);
  const playing = useStore((s) => s.playing);
  const [flash, setFlash] = useState<'play' | 'pause' | null>(null);

  useEffect(() => {
    if (canvas.current) {
      try {
        preview.attach(canvas.current);
      } catch (e) {
        console.error(e);
      }
    }
  }, []);

  // Click the picture to play / pause, with a brief centre icon as feedback. The toggle waits a moment
  // so a double-click can instead drop a new text spot where you clicked.
  const clickTimer = useRef(0);
  const onClick = (e: MouseEvent) => {
    if (empty || e.detail > 1) return;
    if (editState.active || performance.now() - editState.endedAt < 400) return; // that click just finished typing
    if (store.findClip(store.get().selectedClipId)?.kind === 'text') { store.select(null); return; } // click away = deselect
    clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => {
      preview.toggle();
      setFlash(store.get().playing ? 'play' : 'pause');
      setTimeout(() => setFlash(null), 450);
    }, 220);
  };
  const onDblClick = (e: MouseEvent) => {
    if (empty) return;
    clearTimeout(clickTimer.current);
    const cv = canvas.current!;
    const r = cv.getBoundingClientRect();
    const a = cv.width / cv.height;
    const w = Math.min(r.width, r.height * a);
    const h = w / a;
    const x = (e.clientX - r.left - (r.width - w) / 2) / w;
    const y = (e.clientY - r.top - (r.height - h) / 2) / h;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    if (store.get().playing) preview.pause();
    const c = store.addText('plain', { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 });
    requestTextEdit(c.id);
  };

  return (
    <section class="player" aria-label="Preview">
      <div ref={stage} class={`player-stage ${empty ? '' : 'clickable'}`} onClick={onClick} onDblClick={onDblClick} title={empty ? undefined : playing ? 'Click to pause' : 'Click to play · double-click to add text here'}>
        <canvas ref={canvas} class="player-canvas" />
        <TextOverlay stage={stage} canvas={canvas} />
        {flash && <div class="player-flash" key={flash}><Icon name={flash} size={28} /></div>}
        {empty && (
          <div class="empty" onClick={(e) => e.stopPropagation()}>
            <Icon name="film" size={32} />
            <div class="empty-title">Drop video files here</div>
            <div class="muted">.mov · .mp4 · .m4v. Everything stays on this device.</div>
            <button class="btn" onClick={onImport}><Icon name="import" /> Import…</button>
          </div>
        )}
      </div>
      <ScrubBar />
    </section>
  );
}

/** Thin bar under the preview: click or drag anywhere to jump to that time. */
function ScrubBar() {
  const duration = useStore((s) => projectDuration(s.project));
  const playhead = useStore((s) => s.playhead);
  const bar = useRef<HTMLDivElement>(null);
  const resume = useRef(false);
  const [hover, setHover] = useState<number | null>(null);

  const timeAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * duration;
  };
  const down = (e: PointerEvent) => {
    if (duration <= 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resume.current = store.get().playing;
    if (resume.current) preview.pause();
    preview.seek(timeAt(e.clientX));
  };
  const move = (e: PointerEvent) => {
    if (duration <= 0) return;
    setHover(timeAt(e.clientX));
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) preview.seek(timeAt(e.clientX));
  };
  const up = () => {
    if (resume.current) preview.play();
    resume.current = false;
  };

  const frac = duration > 0 ? Math.min(1, playhead / duration) : 0;
  return (
    <div ref={bar} class={`scrubbar ${duration > 0 ? '' : 'disabled'}`} role="slider" aria-label="Seek"
      aria-valuemin={0} aria-valuemax={duration} aria-valuenow={playhead} aria-valuetext={timecode(playhead)}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setHover(null)}>
      <div class="scrub-track">
        <div class="scrub-fill" style={{ width: `${frac * 100}%` }} />
        <div class="scrub-knob" style={{ left: `${frac * 100}%` }} />
      </div>
      {hover !== null && duration > 0 && (
        <div class="scrub-tip" style={{ left: `${(hover / duration) * 100}%` }}>{timecode(hover)}</div>
      )}
    </div>
  );
}


/** Edits the selected text clip: its words and its style. */
