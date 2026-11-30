import { useEffect, useRef, useState } from 'preact/hooks';
import { preview } from '../media/previewEngine';
import { store, useStore } from '../model/store';
import { projectDuration, timecode } from '../model/types';
import { Icon } from './Icon';

export function PlayerView({ onImport }: { onImport: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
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

  // Click the picture to play / pause, with a brief centre icon as feedback.
  const onClick = () => {
    if (empty) return;
    preview.toggle();
    setFlash(store.get().playing ? 'play' : 'pause');
    setTimeout(() => setFlash(null), 450);
  };

  return (
    <section class="player" aria-label="Preview">
      <div class={`player-stage ${empty ? '' : 'clickable'}`} onClick={onClick} title={empty ? undefined : playing ? 'Click to pause' : 'Click to play'}>
        <canvas ref={canvas} class="player-canvas" />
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
