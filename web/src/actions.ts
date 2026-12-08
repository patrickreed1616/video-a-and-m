import { isAudioFile, isVideoFile, registerFile } from './media/registry';
import { rememberHandle } from './model/persist';
import { store } from './model/store';
import { type Clip, uid } from './model/types';
import { type MusicTrack, music } from './music/musicLibrary';

type Notify = (msg: string) => void;
let notify: Notify = (m) => console.warn(m);
export const setNotifier = (fn: Notify) => (notify = fn);
export const toast = (m: string) => notify(m);

/** A file to import, with the handle it came from when the browser offers one (used to re-open it on restore). */
export interface ImportItem { file: File; handle?: FileSystemFileHandle }

type HandleItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

/**
 * Files from a drop, with their handles where the browser offers them (Chromium). Must be called during the
 * drop event itself: the data transfer is emptied once the handler returns.
 */
export function dropItems(dt: DataTransfer): Promise<ImportItem[]> {
  const files = [...dt.files];
  const handles = [...dt.items].filter((i) => i.kind === 'file').map((i) => (i as HandleItem).getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null));
  return Promise.all(handles).then((hs) => files.map((file) => {
    const h = hs.find((x) => x?.kind === 'file' && x.name === file.name) as FileSystemFileHandle | undefined;
    return { file, handle: h };
  }));
}

type OpenPicker = (o: unknown) => Promise<FileSystemFileHandle[]>;
/**
 * Opens the system file picker for video and audio. Returns null when this browser has no
 * showOpenFilePicker (the caller then uses a plain file input), [] when the user cancels.
 */
export async function pickMediaFiles(): Promise<ImportItem[] | null> {
  const picker = (window as unknown as { showOpenFilePicker?: OpenPicker }).showOpenFilePicker;
  if (!picker) return null;
  let handles: FileSystemFileHandle[];
  try {
    handles = await picker({
      multiple: true,
      types: [{ description: 'Video and audio', accept: {
        'video/*': ['.mp4', '.mov', '.m4v'],
        'audio/*': ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac', '.opus'],
      } }],
    });
  } catch {
    return [];
  }
  return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
}

/** Imports dropped / picked files. Videos go on the video track, audio files on the audio track at `audioAt`. */
export async function importFiles(input: (File | ImportItem)[], audioAt = store.get().playhead) {
  const clips: Clip[] = [];
  const failed: string[] = [];
  let firstName: string | undefined;
  for (const entry of input) {
    const { file, handle } = entry instanceof File ? { file: entry, handle: undefined } : entry;
    const video = isVideoFile(file);
    if (!video && !isAudioFile(file)) {
      failed.push(`${file.name} (not a video or audio file)`);
      continue;
    }
    try {
      const m = await registerFile(file);
      if (m.duration <= 0.1) throw new Error('too short');
      if (handle) rememberHandle(m.id, handle);
      if (m.hasVideo) {
        firstName ??= m.name;
        clips.push({ id: uid(), kind: 'video', sourceId: m.id, title: m.name, sourceDuration: m.duration, sourceStart: 0, duration: m.duration, timelineStart: 0, volume: 1 });
      } else {
        clips.push({ id: uid(), kind: 'audio', sourceId: m.id, title: m.name, sourceDuration: m.duration, sourceStart: 0, duration: m.duration, timelineStart: Math.max(0, audioAt), volume: 0.8, fadeOut: Math.min(0.5, m.duration / 2) });
      }
    } catch (e) {
      failed.push(`${file.name} (${e instanceof Error ? e.message : 'unreadable'})`);
    }
  }
  const wasEmpty = store.get().project.videoClips.length === 0 && store.get().project.audioClips.length === 0;
  store.addClips(clips, firstName);
  if (wasEmpty && clips.length) store.fitZoom();
  if (failed.length) notify(`Couldn’t import: ${failed.join(', ')}`);
}

/** Drops a library track onto the audio track at `time`. */
export async function addMusic(track: MusicTrack, time: number) {
  try {
    const file = await music.fileFor(track);
    const m = await registerFile(file, `music:${track.id}`);
    const length = m.duration || track.duration;
    const clip: Clip = { id: uid(), kind: 'audio', sourceId: m.id, title: track.title, sourceDuration: length, sourceStart: 0, duration: length, timelineStart: Math.max(0, time), volume: 0.8, fadeOut: Math.min(0.5, length / 2) };
    store.addClips([clip]);
    store.select(clip.id);
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e));
  }
}
