import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../actions';
import {
  type MediaRef, PROJECT_EXT, type SavedProject, loadAutosave, parseProjectFile, relinkAutomatically, relinkWithFiles,
  saveAutosave, saveProjectFile, withoutMissing,
} from '../model/persist';
import { emptyProject, store, useStore } from '../model/store';
import { Icon } from './Icon';

/** Opening a saved project: the project file (or autosave) waiting to be loaded, and what's still missing. */
interface Pending {
  saved: SavedProject;
  /** null = still looking for the media. */
  missing: MediaRef[] | null;
  /** The autosave offer shows as a banner until you click Restore. */
  offer: boolean;
}

let openFileInput: () => void = () => {};

/** Ctrl/⌘ O, or Open… in the project menu. */
export function openProject() { openFileInput(); }

export async function saveProject() {
  try {
    const name = await saveProjectFile(store.get().project);
    if (name) toast(`Saved ${name}. It keeps the edit, not the media: keep the video files next to it.`);
  } catch (e) {
    toast(`Couldn’t save the project: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function newProject() {
  const p = store.get().project;
  const hasWork = p.videoClips.length + p.audioClips.length + p.textClips.length > 0;
  if (hasWork && !confirm('Start a new project? The current one is closed (save it first if you want to keep it).')) return;
  store.loadProject(emptyProject());
}

export function renameProject() {
  const name = prompt('Project name', store.get().project.name);
  if (name?.trim()) store.renameProject(name.trim());
}

const hasClips = (p: SavedProject['project']) => p.videoClips.length + p.audioClips.length + p.textClips.length > 0;

/** Autosaves every edit, offers to restore the last project on start, and runs Open… / re-linking. */
export function ProjectDialogs() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const projectInput = useRef<HTMLInputElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const empty = useStore((s) => !hasClips(s.project));

  openFileInput = () => projectInput.current?.click();

  // Autosave: every change to the project after the first edit, debounced.
  useEffect(() => {
    let last = store.get().project;
    let timer = 0;
    let dirty = false;
    const save = () => { clearTimeout(timer); if (dirty) { dirty = false; saveAutosave(last); } };
    const unsub = store.subscribe(() => {
      const p = store.get().project;
      if (p === last) return;
      last = p;
      dirty = true;
      clearTimeout(timer);
      timer = window.setTimeout(save, 400);
    });
    const flush = save;
    window.addEventListener('pagehide', flush);
    // Offer the last project if the editor is still empty.
    loadAutosave().then((saved) => {
      if (saved && hasClips(saved.project) && !hasClips(store.get().project)) setPending({ saved, missing: null, offer: true });
    });
    return () => { unsub(); window.removeEventListener('pagehide', flush); };
  }, []);

  // The autosave offer goes away once you start something new.
  useEffect(() => {
    if (!empty && pending?.offer) setPending(null);
  }, [empty]);

  const finish = (saved: SavedProject) => {
    const project = withoutMissing(saved.project);
    store.loadProject(project);
    store.fitZoom();
    setPending(null);
    const dropped = hasClips(saved.project) && project.videoClips.length + project.audioClips.length < saved.project.videoClips.length + saved.project.audioClips.length;
    toast(dropped ? `Opened “${project.name}” without the clips whose files are missing.` : `Opened “${project.name}”.`);
  };

  const relink = async (p: Pending) => {
    setBusy(true);
    try {
      const missing = await relinkAutomatically(p.saved);
      if (!missing.length) finish(p.saved);
      else setPending({ ...p, offer: false, missing });
    } finally {
      setBusy(false);
    }
  };

  const onProjectFile = async (file: File) => {
    try {
      const saved = parseProjectFile(await file.text());
      const p = { saved, missing: null, offer: false };
      setPending(p);
      await relink(p);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const onMediaFiles = async (files: File[]) => {
    if (!pending?.missing) return;
    setBusy(true);
    try {
      const left = await relinkWithFiles(pending.missing, files);
      if (!left.length) finish(pending.saved);
      else setPending({ ...pending, missing: left });
    } finally {
      setBusy(false);
    }
  };

  const inputs = (
    <>
      <input ref={projectInput} type="file" hidden accept={`${PROJECT_EXT},application/json`}
        onChange={(e) => { const el = e.target as HTMLInputElement; const f = el.files?.[0]; el.value = ''; if (f) onProjectFile(f); }} />
      <input ref={mediaInput} type="file" hidden multiple accept="video/*,audio/*,.mov,.mp4,.m4v"
        onChange={(e) => { const el = e.target as HTMLInputElement; const fs = [...(el.files ?? [])]; el.value = ''; if (fs.length) onMediaFiles(fs); }} />
    </>
  );

  if (!pending) return inputs;
  const { saved, missing, offer } = pending;
  const clipCount = saved.project.videoClips.length + saved.project.audioClips.length + saved.project.textClips.length;

  if (offer) {
    return (
      <>
        {inputs}
        <div class="restore-banner" role="status">
          <Icon name="undo" size={14} />
          <span>Pick up where you left off? <strong>{saved.project.name}</strong> <span class="muted">· {clipCount} clip{clipCount === 1 ? '' : 's'} · {ago(saved.savedAt)}</span></span>
          <button class="btn small primary" disabled={busy} onClick={() => relink(pending)}>{busy ? 'Opening…' : 'Restore'}</button>
          <button class="icon-btn" aria-label="Dismiss" title="Start fresh" onClick={() => setPending(null)}><Icon name="x" size={14} /></button>
        </div>
      </>
    );
  }

  return (
    <>
      {inputs}
      <div class="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) setPending(null); }}>
        <div class="modal project-open" role="dialog" aria-label="Open project">
          <h2>Open “{saved.project.name}”</h2>
          {missing === null ? (
            <p class="muted">Finding the media files…</p>
          ) : (
            <>
              <p>{missing.length === 1 ? 'One file this project uses isn’t open yet.' : `${missing.length} files this project uses aren’t open yet.`} Locate them and they’re matched by name.</p>
              <ul class="missing-list">
                {missing.map((m) => <li key={m.id}><span class="mono">{m.name}</span>{m.size > 0 && <span class="muted small"> · {(m.size / 1e6).toFixed(1)} MB</span>}</li>)}
              </ul>
              <div class="row-end">
                <button class="btn" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
                <button class="btn" disabled={busy} onClick={() => finish(saved)} title="Open the project; clips whose files are missing are left out">Open without them</button>
                <button class="btn" disabled={busy} onClick={() => relink(pending)} title="Ask the browser for access to the files this project was made with">Allow access</button>
                <button class="btn primary" disabled={busy} onClick={() => mediaInput.current?.click()}>Locate files…</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function ago(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}
