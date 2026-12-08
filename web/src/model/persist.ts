import { getMedia, registerFile } from '../media/registry';
import { music } from '../music/musicLibrary';
import type { Clip, Project } from './types';

/**
 * Saving and opening projects.
 *
 * A project is only the edit (clips, text, lighting): the media stays where it is. Each source file is
 * remembered by name, size and date, plus a file handle where the browser can give one (Chrome/Edge),
 * so on restore it can be re-opened with one permission click. Anything else is re-linked by picking
 * the files again, matched by name and size. Library music is fetched again by its track id.
 *
 * The current project is autosaved to IndexedDB on every edit, so a reload or crash never loses work.
 */

export const PROJECT_EXT = '.vamproj';
const FORMAT = 'video-a-and-m-project';

export interface MediaRef {
  /** sourceId the clips use. */
  id: string;
  name: string;
  size: number;
  lastModified: number;
  type: string;
}

export interface SavedProject {
  format: typeof FORMAT;
  version: 1;
  savedAt: number;
  project: Project;
  media: MediaRef[];
}

/** Library and "My audio" tracks are re-loaded from the music library, not re-linked by hand. */
const isMusicId = (id: string) => id.startsWith('music:');

const allClips = (p: Project): Clip[] => [...p.videoClips, ...p.audioClips, ...p.textClips];

export function sourceIds(p: Project): string[] {
  return [...new Set(allClips(p).map((c) => c.sourceId).filter(Boolean))];
}

export function serialize(project: Project): SavedProject {
  const media: MediaRef[] = [];
  for (const id of sourceIds(project)) {
    const m = getMedia(id);
    if (!m) continue;
    media.push({ id, name: m.file.name, size: m.file.size, lastModified: m.file.lastModified, type: m.file.type });
  }
  return { format: FORMAT, version: 1, savedAt: Date.now(), project, media };
}

export function parseProjectFile(text: string): SavedProject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file isn’t a Video A&M project.');
  }
  const d = data as Partial<SavedProject>;
  if (d?.format !== FORMAT || !d.project || !Array.isArray(d.project.videoClips)) throw new Error('That file isn’t a Video A&M project.');
  if (d.version !== 1) throw new Error('This project was saved by a newer version of Video A&M.');
  const p = d.project;
  return {
    ...(d as SavedProject),
    media: Array.isArray(d.media) ? d.media : [],
    project: { ...p, audioClips: p.audioClips ?? [], textClips: p.textClips ?? [], duckMusic: !!p.duckMusic },
  };
}

// ---- IndexedDB: autosave + file handles -------------------------------------------------------

const DB = 'video-a-and-m-projects';
const KV = 'kv';
const HANDLES = 'handles';
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(KV);
      req.result.createObjectStore(HANDLES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idb<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Remembers the handle a file was opened from (Chromium), so a restore can re-open it. */
export function rememberHandle(sourceId: string, handle: FileSystemFileHandle) {
  idb(HANDLES, 'readwrite', (s) => s.put(handle, sourceId)).catch(() => {});
}

const getHandle = (sourceId: string) =>
  idb<FileSystemFileHandle | undefined>(HANDLES, 'readonly', (s) => s.get(sourceId)).catch(() => undefined);

export function saveAutosave(project: Project) {
  return idb(KV, 'readwrite', (s) => s.put(serialize(project), 'autosave')).catch(() => {});
}

export function loadAutosave() {
  return idb<SavedProject | undefined>(KV, 'readonly', (s) => s.get('autosave')).catch(() => undefined);
}

export function clearAutosave() {
  return idb(KV, 'readwrite', (s) => s.delete('autosave')).catch(() => {});
}

// ---- Re-linking media ------------------------------------------------------------------------

type PermissionHandle = FileSystemFileHandle & {
  queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
};

const sameFile = (ref: MediaRef, f: File) => f.name === ref.name && f.size === ref.size;

/**
 * Loads every source the project needs that isn't loaded yet: library music from the library, files from
 * their saved handles. Call from a click (handles may ask for permission). Returns the refs still missing.
 */
export async function relinkAutomatically(saved: SavedProject): Promise<MediaRef[]> {
  const missing: MediaRef[] = [];
  const needed = sourceIds(saved.project).filter((id) => !getMedia(id));
  if (needed.some(isMusicId)) await music.search('');
  for (const id of needed) {
    const ref = saved.media.find((r) => r.id === id) ?? { id, name: id, size: -1, lastModified: 0, type: '' };
    try {
      if (isMusicId(id)) {
        const track = music.track(id.slice('music:'.length));
        if (!track) throw new Error('not in the library');
        await registerFile(await music.fileFor(track), id);
        continue;
      }
      const h = (await getHandle(id)) as PermissionHandle | undefined;
      if (h) {
        let perm = (await h.queryPermission?.({ mode: 'read' })) ?? 'granted';
        if (perm !== 'granted') perm = (await h.requestPermission?.({ mode: 'read' })) ?? 'denied';
        if (perm === 'granted') {
          const f = await h.getFile();
          if (ref.size < 0 || sameFile(ref, f)) { await registerFile(f, id); continue; }
        }
      }
    } catch {
      // fall through to "missing"
    }
    missing.push(ref);
  }
  return missing;
}

/** Matches picked files to missing refs (name + size, then name alone). Returns the refs still missing. */
export async function relinkWithFiles(missing: MediaRef[], files: File[]): Promise<MediaRef[]> {
  const left: MediaRef[] = [];
  const used = new Set<File>();
  for (const ref of missing) {
    const f = files.find((x) => !used.has(x) && sameFile(ref, x)) ?? files.find((x) => !used.has(x) && x.name === ref.name);
    if (!f) { left.push(ref); continue; }
    try {
      await registerFile(f, ref.id);
      used.add(f);
    } catch {
      left.push(ref);
    }
  }
  return left;
}

/** The project without clips whose media couldn't be found (so preview and export never hit a hole). */
export function withoutMissing(project: Project): Project {
  const ok = (c: Clip) => c.kind === 'text' || !!getMedia(c.sourceId);
  return { ...project, videoClips: project.videoClips.filter(ok), audioClips: project.audioClips.filter(ok) };
}

/** Starts the download of a project file (Save As in browsers without the save dialog). */
export async function saveProjectFile(project: Project): Promise<string | null> {
  const json = JSON.stringify(serialize(project), null, 1);
  const name = `${(project.name || 'Untitled').replace(/[\\/:*?"<>|]/g, '-')}${PROJECT_EXT}`;
  const picker = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (picker) {
    let handle: FileSystemFileHandle;
    try {
      handle = await picker({ suggestedName: name, types: [{ description: 'Video A&M project', accept: { 'application/json': [PROJECT_EXT] } }] });
    } catch {
      return null; // closed the dialog
    }
    const w = await handle.createWritable();
    await w.write(json);
    await w.close();
    return handle.name;
  }
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return name;
}
