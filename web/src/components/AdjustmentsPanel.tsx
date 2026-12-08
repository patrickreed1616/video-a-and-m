import { useEffect, useState } from 'preact/hooks';
import { store, useStore } from '../model/store';
import { type Adjustments, NEUTRAL_ADJUSTMENTS } from '../model/types';

const ROWS: { key: keyof Adjustments; label: string; min: number; max: number; step: number; fmt: (v: number) => string }[] = [
  { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.01, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV` },
  { key: 'brightness', label: 'Brightness', min: -0.5, max: 0.5, step: 0.01, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}` },
  { key: 'contrast', label: 'Contrast', min: 0.5, max: 1.5, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, fmt: (v) => v.toFixed(2) },
];

/**
 * Lighting for the whole video, or for the selected video clip only (a clip with its own lighting ignores
 * the whole-video values). The same WebGL shader runs in preview and export.
 */
export function AdjustmentsPanel({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project.adjustments);
  const clip = useStore((s) => {
    const c = store.findClip(s.selectedClipId);
    return c?.kind === 'video' ? c : null;
  });
  // Scope: follows the clip (its own lighting → "This clip") until you pick one.
  const [picked, setPicked] = useState<'video' | 'clip' | null>(null);
  useEffect(() => setPicked(null), [clip?.id]);
  const scope = clip ? picked ?? (clip.adjustments ? 'clip' : 'video') : 'video';
  const a = scope === 'clip' && clip ? clip.adjustments ?? project : project;
  const neutral = ROWS.every((r) => a[r.key] === NEUTRAL_ADJUSTMENTS[r.key]);

  const apply = (patch: Partial<Adjustments>) => {
    if (scope === 'clip' && clip) store.setClipAdjustments(clip.id, patch);
    else store.setAdjustments(patch);
  };
  const key = scope === 'clip' && clip ? `light:${clip.id}` : 'light';

  return (
    <div class="popover" role="dialog" aria-label="Lighting">
      <div class="popover-head">
        <strong>Lighting</strong>
        <button class="icon-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      {clip && (
        <div class="seg full" role="tablist" aria-label="Apply to">
          <button role="tab" class={scope === 'video' ? 'on' : ''} aria-selected={scope === 'video'} onClick={() => setPicked('video')}>Whole video</button>
          <button role="tab" class={scope === 'clip' ? 'on' : ''} aria-selected={scope === 'clip'} onClick={() => setPicked('clip')}
            title={`Only “${clip.title}”`}>This clip{clip.adjustments ? ' •' : ''}</button>
        </div>
      )}
      {clip && scope === 'video' && clip.adjustments && (
        <p class="muted small">This clip has its own lighting, so changes here don’t affect it.</p>
      )}
      {ROWS.map((r) => (
        <label class="slider-row" key={r.key}>
          <span class="slider-label">{r.label}<span class="mono muted">{r.fmt(a[r.key])}</span></span>
          <input type="range" min={r.min} max={r.max} step={r.step} value={a[r.key]}
            onDblClick={() => { store.checkpoint(); apply({ [r.key]: NEUTRAL_ADJUSTMENTS[r.key] }); }}
            onInput={(e) => { store.checkpointFor(key); apply({ [r.key]: Number((e.target as HTMLInputElement).value) }); }} />
        </label>
      ))}
      <div class="row-end">
        {scope === 'clip' && clip?.adjustments && (
          <button class="btn" onClick={() => { store.checkpoint(); store.setClipAdjustments(clip.id, null); }} title="Remove this clip’s own lighting">Use whole-video</button>
        )}
        <button class="btn" disabled={neutral} onClick={() => { store.checkpoint(); apply({ ...NEUTRAL_ADJUSTMENTS }); }}>Reset</button>
      </div>
    </div>
  );
}
