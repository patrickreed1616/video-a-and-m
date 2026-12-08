import { useEffect, useRef, useState } from 'preact/hooks';
import { dropItems, importFiles, pickMediaFiles, setNotifier } from './actions';
import { ExportDialog } from './components/ExportDialog';
import { MusicSidebar } from './components/MusicSidebar';
import { ProjectDialogs, openProject, saveProject } from './components/ProjectDialogs';
import { PlayerView } from './components/PlayerView';
import { Timeline } from './components/Timeline';
import { Toolbar } from './components/Toolbar';
import { preview } from './media/previewEngine';
import { store } from './model/store';
import { clipEnd, projectDuration } from './model/types';
import { duplicateSelected, nudgeSelected, requestTextEdit, selectedText } from './media/textActions';

export function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // The system picker keeps a handle to each file, so a restored project can re-open it; else a file input.
  const openImport = async () => {
    const picked = await pickMediaFiles();
    if (picked === null) fileInput.current?.click();
    else if (picked.length) importFiles(picked);
  };

  useEffect(() => {
    setNotifier((m) => {
      setMessage(m);
      setTimeout(() => setMessage((cur) => (cur === m ? null : cur)), 5000);
    });
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // Text fields keep every key. A slider keeps only the keys it uses, so Space, undo etc. still work after a drag.
      if (t.closest('textarea, select, [contenteditable]')) return;
      if (t instanceof HTMLInputElement && (t.type !== 'range' || /^(Arrow|Home|End|Page)/.test(e.key))) return;
      const mod = e.metaKey || e.ctrlKey;
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key] && !mod && selectedText()) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        nudgeSelected(arrows[e.key][0] * step, arrows[e.key][1] * step);
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); return; }
      if (e.key === 'Enter' && !mod && selectedText()) { e.preventDefault(); requestTextEdit(selectedText()!.id); return; }
      if (e.key === 'Escape' && selectedText()) { store.select(null); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
      if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); openProject(); return; }
      // Playhead: ←/→ one frame (Shift: one second), ↑/↓ previous/next edit point, Home/End.
      if (!mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        preview.pause();
        preview.seek(store.get().playhead + dir * (e.shiftKey ? 1 : 1 / 30));
        return;
      }
      if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        preview.pause();
        preview.seek(editPoint(store.get().playhead, e.key === 'ArrowUp' ? -1 : 1));
        return;
      }
      if (!mod && (e.key === 'Home' || e.key === 'End')) {
        e.preventDefault();
        preview.pause();
        preview.seek(e.key === 'Home' ? 0 : projectDuration(store.get().project));
        return;
      }
      if (e.key === ' ' && !mod) { e.preventDefault(); preview.toggle(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !mod) { e.preventDefault(); store.deleteSelected(e.shiftKey); }
      else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); store.splitAtPlayhead(); }
      else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) store.redo(); else store.undo(); }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); }
      else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); openImport(); }
      else if (!mod && e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); store.fitZoom(); }
      else if (!mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); store.zoomBy(1.5); }
      else if (!mod && (e.key === '-' || e.key === '_')) { e.preventDefault(); store.zoomBy(1 / 1.5); }
      else if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); if (store.get().project.videoClips.length) setExportOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);


  return (
    <div class="app"
      onDragOver={(e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (e.target === e.currentTarget) setDropping(false); }}
      onDrop={(e) => {
        setDropping(false);
        if (!e.dataTransfer?.files.length) return;
        e.preventDefault();
        dropItems(e.dataTransfer).then((items) => importFiles(items));
      }}>
      <main class="editor">
        <PlayerView onImport={openImport} />
        <Toolbar onImport={openImport} onExport={() => setExportOpen(true)} />
        <Timeline />
      </main>
      <MusicSidebar />
      <input ref={fileInput} type="file" multiple hidden
        accept="video/mp4,video/quicktime,video/x-m4v,.mov,.mp4,.m4v,audio/*"
        onChange={(e) => { const el = e.target as HTMLInputElement; if (el.files) importFiles([...el.files]); el.value = ''; }} />
      {dropping && <div class="drop-overlay">Drop to import</div>}
      <ProjectDialogs />
      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
      {message && <div class="toast" role="status">{message}</div>}
    </div>
  );
}

/** The nearest clip start or end before (dir -1) or after (dir 1) time t, on any track. */
function editPoint(t: number, dir: -1 | 1): number {
  const p = store.get().project;
  const points = [0, ...[...p.videoClips, ...p.audioClips, ...p.textClips].flatMap((c) => [c.timelineStart, clipEnd(c)])];
  const eps = 1e-3;
  const pick = dir < 0 ? points.filter((x) => x < t - eps).sort((a, b) => b - a)[0] : points.filter((x) => x > t + eps).sort((a, b) => a - b)[0];
  return pick ?? t;
}
