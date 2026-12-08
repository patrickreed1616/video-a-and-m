import { useEffect, useState } from 'preact/hooks';
import { toast } from '../actions';
import { preview } from '../media/previewEngine';
import { MAX_ZOOM, fitZoomOf, minZoomOf, store, useStore, zoomOf } from '../model/store';
import { projectDuration, timecode } from '../model/types';
import { AdjustmentsPanel } from './AdjustmentsPanel';
import { duckingPreview } from '../media/ducking';
import type { TextPreset } from '../model/types';
import { Icon } from './Icon';
import { requestTextEdit } from '../media/textActions';
import { newProject, openProject, renameProject, saveProject } from './ProjectDialogs';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function Toolbar({ onImport, onExport }: { onImport: () => void; onExport: () => void }) {
  const playing = useStore((s) => s.playing);
  const playhead = useStore((s) => s.playhead);
  const duration = useStore((s) => projectDuration(s.project));
  const hasVideo = useStore((s) => s.project.videoClips.length > 0);
  const selected = useStore((s) => s.selectedClipId);
  const canUndo = useStore((s) => s.canUndo);
  const canRedo = useStore((s) => s.canRedo);
  const pps = useStore(zoomOf);
  const minZoom = useStore(minZoomOf);
  const isFit = useStore((s) => Math.abs(zoomOf(s) - fitZoomOf(s)) < 0.5);
  const [showLighting, setShowLighting] = useState(false);
  const [showText, setShowText] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const duck = useStore((s) => s.project.duckMusic);
  const hasMusic = useStore((s) => s.project.audioClips.length > 0);
  const selectedKind = useStore((s) => (s.selectedClipId ? store.findClip(s.selectedClipId)?.kind : undefined));
  const [duckStatus, setDuckStatus] = useState(duckingPreview.status);
  useEffect(() => duckingPreview.subscribe(() => setDuckStatus(duckingPreview.status)), []);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallEvent(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const split = () => {
    if (!store.splitAtPlayhead()) toast('Put the playhead inside a clip to split it.');
  };

  // Log-scale zoom slider so both "whole project" and "frame detail" are reachable.
  const lo = Math.log(minZoom);
  const hi = Math.log(MAX_ZOOM);
  const slider = hi - lo < 1e-6 ? 1 : (Math.log(pps) - lo) / (hi - lo);

  return (
    <div class="toolbar" role="toolbar" aria-label="Editing tools">
      <div class="tb-group popover-anchor">
        <button class={`tb icon ${showProject ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={showProject} onClick={() => setShowProject(!showProject)} title="Project: new, open, save" aria-label="Project menu">
          <Icon name="folder" />
        </button>
        {showProject && (
          <div class="popover menu" role="menu" onClick={() => setShowProject(false)}>
            <button role="menuitem" class="menu-item" onClick={newProject}><span><strong>New project</strong></span></button>
            <button role="menuitem" class="menu-item" onClick={openProject}><span><strong>Open…</strong><span class="muted small">Ctrl/⌘ O</span></span></button>
            <button role="menuitem" class="menu-item" onClick={saveProject}><span><strong>Save a copy…</strong><span class="muted small">Ctrl/⌘ S · your work is also saved automatically</span></span></button>
            <button role="menuitem" class="menu-item" onClick={renameProject}><span><strong>Rename…</strong></span></button>
          </div>
        )}
        <button class="tb compact" onClick={onImport} aria-label="Import" title="Import video or audio (Ctrl/⌘ I)"><Icon name="import" /><span>Import</span></button>
      </div>
      <div class="tb-group transport">
        <button class="tb icon play" onClick={() => preview.toggle()} disabled={duration <= 0} title="Play / Pause (Space)" aria-label={playing ? 'Pause' : 'Play'}>
          <Icon name={playing ? 'pause' : 'play'} />
        </button>
        <span class="time"><span class="time-now">{timecode(playhead)}</span><span class="time-sep">/</span>{timecode(duration)}</span>
      </div>
      <div class="tb-group">
        <button class="tb compact" onClick={split} aria-label="Split" disabled={duration <= 0} title="Split at playhead (Ctrl/⌘ B)"><Icon name="scissors" /><span>Split</span></button>
        <button class="tb compact" onClick={(e) => store.deleteSelected(e.shiftKey)} aria-label="Delete" disabled={!selected} title="Delete selected clip (Delete). The audio and text tracks keep the gap; Shift-click or Shift+Delete to close it"><Icon name="trash" /><span>Delete</span></button>
        <button class="tb icon" onClick={() => store.deleteSelected(true)} disabled={!selected || selectedKind === 'video'} aria-label="Ripple delete"
          title="Ripple delete (Shift+Delete): delete and pull the later clips on that track left to close the gap. Video always closes up"><Icon name="ripple" /></button>
        <button class="tb icon" onClick={() => store.undo()} disabled={!canUndo} title="Undo (Ctrl/⌘ Z)" aria-label="Undo"><Icon name="undo" /></button>
        <button class="tb icon" onClick={() => store.redo()} disabled={!canRedo} title="Redo (Shift Ctrl/⌘ Z)" aria-label="Redo"><Icon name="redo" /></button>
      </div>
      <div class="tb-group popover-anchor">
        <button class={`tb compact-md ${showLighting ? 'on' : ''}`} aria-label="Lighting" aria-pressed={showLighting} onClick={() => setShowLighting(!showLighting)} title="Exposure, brightness, contrast, saturation">
          <Icon name="sun" /><span>Lighting</span>
        </button>
        {showLighting && <AdjustmentsPanel onClose={() => setShowLighting(false)} />}
      </div>
      <div class="tb-group popover-anchor">
        <button class={`tb compact-md ${showText ? 'on' : ''}`} aria-label="Text" aria-pressed={showText} aria-haspopup="menu" onClick={() => setShowText(!showText)} title="Add a text spot at the playhead (or double-click the picture where you want it)">
          <Icon name="text" /><span>Text</span>
        </button>
        {showText && (
          <div class="popover menu" role="menu">
            {([['plain', 'Text', 'Plain box, style it your way'], ['title', 'Title', 'Big and bold, centred'], ['caption', 'Caption', 'Bottom, on a dark box']] as [TextPreset, string, string][]).map(([id, label, hint]) => (
              <button key={id} role="menuitem" class="menu-item" data-preset={id} onClick={() => { const c = store.addText(id); setShowText(false); requestTextEdit(c.id); }}>
                <span class={`preset-swatch ${id}`} /><span><strong>{label}</strong><span class="muted small">{hint}</span></span>
              </button>
            ))}
          </div>
        )}
      </div>
      <ClipVolume />
      <label class={`switch ${duck ? 'on' : ''}`} title="Lower the music automatically while someone speaks in your video clips (analysed on this device)">
        <input type="checkbox" checked={duck} disabled={!hasMusic && !duck} onChange={(e) => store.setDuckMusic((e.target as HTMLInputElement).checked)} aria-label="Duck music under voice" />
        <span class="switch-track"><span class="switch-knob" /></span>
        <span class="switch-icon"><Icon name="duck" size={14} /></span>
        <span class="switch-label">Duck music{duck && duckStatus === 'analyzing' ? '…' : ''}</span>
      </label>
      <span class="spacer" />
      <div class="tb-group zoom" title="Timeline zoom">
        <button class="tb icon" onClick={() => store.zoomBy(1 / 1.5)} disabled={pps <= minZoom + 1e-6} title="Zoom out (-)" aria-label="Zoom out"><Icon name="zoomOut" /></button>
        <input type="range" min={0} max={1} step={0.001} value={slider} aria-label="Timeline zoom"
          onInput={(e) => store.setZoom(Math.exp(lo + Number((e.target as HTMLInputElement).value) * (hi - lo)))} />
        <button class="tb icon" onClick={() => store.zoomBy(1.5)} disabled={pps >= MAX_ZOOM - 1e-6} title="Zoom in (+)" aria-label="Zoom in"><Icon name="zoomIn" /></button>
        <button class={`tb compact ${isFit && duration > 0 ? 'on' : ''}`} onClick={() => store.fitZoom()} aria-label="Fit" disabled={duration <= 0} title="Fit whole project to window (Shift Z)"><Icon name="fit" /><span>Fit</span></button>
      </div>
      {installEvent && (
        <button class="tb" title="Install Video A&M as an app" onClick={async () => {
          await installEvent.prompt();
          setInstallEvent(null);
        }}><Icon name="install" /><span>Install</span></button>
      )}
      <button class="btn primary" onClick={onExport} disabled={!hasVideo} title="Export MP4 for YouTube (Ctrl/⌘ E)">
        <Icon name="export" /><span>Export</span>
      </button>
    </div>
  );
}

/**
 * Volume of the selected video or audio clip (0–100 %), in a popover so the toolbar keeps its layout. The
 * same value drives the preview, the ducking analysis and the export mix.
 */
function ClipVolume() {
  const clip = useStore((s) => {
    const c = store.findClip(s.selectedClipId);
    return c && c.kind !== 'text' ? c : null;
  });
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!clip) setOpen(false); }, [!clip]);
  const set = (v: number) => { if (!clip) return; store.checkpointFor(`volume:${clip.id}`); store.setClipVolume(clip.id, v); };
  const pct = clip ? Math.round(clip.volume * 100) : 100;
  return (
    <div class="tb-group popover-anchor">
      <button class={`tb icon ${open ? 'on' : ''}`} disabled={!clip} aria-pressed={open} onClick={() => setOpen(!open)} aria-label="Clip volume"
        title={clip ? `Volume of “${clip.title}”: ${pct}%` : 'Clip volume (select a video or music clip)'}>
        <Icon name={clip && clip.volume === 0 ? 'mute' : 'volume'} />
      </button>
      {open && clip && (
        <div class="popover clip-volume" role="dialog" aria-label="Clip volume">
          <div class="popover-head">
            <strong class="ellipsis">{clip.title}</strong>
            <button class="icon-btn" onClick={() => setOpen(false)} aria-label="Close">×</button>
          </div>
          <label class="slider-row">
            <span class="slider-label">Volume<span class="mono muted">{pct}%</span></span>
            <input type="range" min={0} max={100} step={1} value={pct} aria-label="Volume"
              onInput={(e) => set(Number((e.target as HTMLInputElement).value) / 100)}
              onDblClick={() => set(clip.kind === 'audio' ? 0.8 : 1)} />
          </label>
          <div class="row-end">
            <button class="btn small" onClick={() => set(clip.volume > 0 ? 0 : clip.kind === 'audio' ? 0.8 : 1)}>{clip.volume > 0 ? 'Mute' : 'Unmute'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
