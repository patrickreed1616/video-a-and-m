import { registerFile } from '../media/registry';

import catalogJson from './catalog.json';

export type GenreId = 'lofi' | 'acoustic' | 'hiphop' | 'rock';
export type MoodId = 'upbeat' | 'calm' | 'epic' | 'dark';
export type EnergyId = 'low' | 'medium' | 'high';

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  /** Genre label for display ('' for user files). */
  genre: string;
  /** Seconds (0 = unknown). */
  duration: number;
  license: string;
  licenseUrl?: string;
  /** Which source produced it. */
  sourceName: string;
  /** True when the audio can be loaded into the editor (hosted catalog file or a user file). */
  available: boolean;
  /** Catalog-only metadata. */
  genreId?: GenreId;
  mood?: MoodId;
  energy?: EnergyId;
  bpm?: number | null;
  sourceUrl?: string;
  stemsUrl?: string | null;
  stemCount?: number;
  credit?: string;
  /** URL an <audio> element can play for a preview, if any. */
  previewUrl?: string | null;
}

/**
 * Anything that can list royalty-free music. Implement this to plug in a remote catalog
 * (e.g. Freesound) later; see FreesoundSource below and the README.
 */
export interface MusicSource {
  readonly name: string;
  search(query: string, signal?: AbortSignal): Promise<MusicTrack[]>;
  /** Returns the audio as a File (local sources return it directly; remote sources download it). */
  getFile(track: MusicTrack): Promise<File>;
}

const matches = (t: MusicTrack, q: string) => {
  const s = q.trim().toLowerCase();
  return !s || [t.title, t.artist, t.genre].some((x) => x.toLowerCase().includes(s));
};

// ---------------------------------------------------------------------------
// Curated catalog: src/music/catalog.json (metadata only, 103 real CC BY tracks).
// The audio is hosted OUTSIDE the app bundle, on GitHub Pages (repo patrickreed1616/video-a-and-m-music):
// <baseUrl>/<file>, where baseUrl is VITE_MUSIC_BASE_URL at build time or catalog.hosting.baseUrl.
// Without a base URL, tracks stay browsable and credited, Kevin MacLeod previews stream from
// incompetech.com, and adding to the timeline is disabled (the original sites send no CORS headers).

export interface CatalogStem { name: string; file: string }
export interface CatalogTrack {
  id: string; title: string; artist: string; source: 'incompetech' | 'ccmixter';
  sourceUrl: string; license: string; licenseUrl: string;
  genre: GenreId; mood: MoodId; energy: EnergyId; duration: number; bpm: number | null;
  file: string; originalAudioUrl: string; previewUrl: string | null;
  stemsUrl: string | null; stems: CatalogStem[]; featuring?: string; credit: string;
  verified: { date: string; method: string };
}
export interface Catalog {
  version: number; generated: string; note: string;
  hosting: { status: string; baseUrl: string | null; repo?: string; encoding?: string };
  genres: { id: GenreId; label: string }[];
  moods: { id: MoodId; label: string }[];
  energies: { id: EnergyId; label: string }[];
  tracks: CatalogTrack[];
}

export const catalog = catalogJson as unknown as Catalog;
export const genreLabel = (id: string) => catalog.genres.find((g) => g.id === id)?.label ?? id;
export const moodLabel = (id: string) => catalog.moods.find((g) => g.id === id)?.label ?? id;

export function musicBaseUrl(): string | null {
  const v = (import.meta.env.VITE_MUSIC_BASE_URL as string | undefined) || catalog.hosting.baseUrl;
  return v ? v.replace(/\/+$/, '') : null;
}

export class CatalogSource implements MusicSource {
  readonly name = 'Library';
  private readonly byId = new Map(catalog.tracks.map((t) => [`catalog:${t.id}`, t]));

  audioUrl(entry: CatalogTrack): string | null {
    const base = musicBaseUrl();
    return base ? `${base}/${entry.file.split('/').map(encodeURIComponent).join('/')}` : null;
  }

  entry(track: MusicTrack) {
    return this.byId.get(track.id);
  }

  async search(query: string) {
    return catalog.tracks
      .map((e): MusicTrack => {
        const hosted = this.audioUrl(e);
        return {
          id: `catalog:${e.id}`, title: e.title, artist: e.artist, genre: genreLabel(e.genre),
          duration: e.duration, license: e.license, licenseUrl: e.licenseUrl, sourceName: this.name,
          available: !!hosted, genreId: e.genre, mood: e.mood, energy: e.energy, bpm: e.bpm,
          sourceUrl: e.sourceUrl, stemsUrl: e.stemsUrl, stemCount: e.stems.length, credit: e.credit,
          previewUrl: hosted ?? e.previewUrl,
        };
      })
      .filter((t) => matches(t, query))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  }

  async getFile(track: MusicTrack) {
    const entry = this.entry(track);
    const url = entry && this.audioUrl(entry);
    if (!entry || !url) throw new Error(`“${track.title}” isn’t hosted yet, so it can’t be added. Its audio goes live after the track list is approved.`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn’t download “${track.title}” (${res.status}).`);
    const blob = await res.blob();
    return new File([blob], entry.file.split('/').pop() ?? 'track.mp3', { type: blob.type || 'audio/mpeg' });
  }
}

// ---------------------------------------------------------------------------
// "My audio": files the user adds, kept in IndexedDB so they survive reloads (stays on this device).

const DB = 'video-a-and-m';
const STORE = 'user-audio';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

interface StoredAudio { id: string; name: string; duration: number; file: File }

export class UserFilesSource implements MusicSource {
  readonly name = 'My audio';

  private async all(): Promise<StoredAudio[]> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result as StoredAudio[]);
      req.onerror = () => reject(req.error);
    });
  }

  async add(files: File[]) {
    const db = await openDb();
    for (const file of files) {
      const id = `user:${file.name}:${file.size}`;
      let duration = 0;
      try {
        duration = (await registerFile(file, id)).duration;
      } catch {
        continue; // not decodable audio
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ id, name: file.name, duration, file } satisfies StoredAudio);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  async remove(id: string) {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async search(query: string) {
    const rows = await this.all().catch(() => []);
    return rows
      .map((r) => ({
        id: r.id, title: r.name.replace(/\.[^.]+$/, ''), artist: 'Your file', genre: '', duration: r.duration,
        license: 'Your file: confirm it is royalty-free', sourceName: this.name, available: true, previewUrl: null,
      }))
      .filter((t) => matches(t, query))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async getFile(track: MusicTrack) {
    const row = (await this.all()).find((r) => r.id === track.id);
    if (!row) throw new Error('That file is no longer in your library.');
    return row.file;
  }
}

// ---------------------------------------------------------------------------
// Remote source template. NOT enabled. See README "Adding a Freesound source".

export class FreesoundSource implements MusicSource {
  readonly name = 'Freesound';
  constructor(private readonly apiKey: string | undefined) {}

  async search(_query: string): Promise<MusicTrack[]> {
    if (!this.apiKey) throw new Error('Freesound: no API key configured.');
    // TODO: GET https://freesound.org/apiv2/search/text/?query=…&filter=license:"Creative Commons 0"
    //       &fields=id,name,username,duration,license,previews&token=API_KEY
    //       and map results to MusicTrack (license from the response).
    return [];
  }

  async getFile(_track: MusicTrack): Promise<File> {
    // TODO: previews download with the API key; original files need OAuth2.
    throw new Error('Freesound downloads are not implemented yet.');
  }
}

// ---------------------------------------------------------------------------

export class MusicLibrary {
  readonly user = new UserFilesSource();
  readonly catalog = new CatalogSource();
  readonly sources: MusicSource[] = [this.catalog, this.user];
  private byId = new Map<string, MusicTrack>();

  async search(query: string): Promise<{ tracks: MusicTrack[]; errors: string[] }> {
    const errors: string[] = [];
    const lists = await Promise.all(
      this.sources.map((s) => s.search(query).catch((e: unknown) => {
        errors.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
        return [] as MusicTrack[];
      })),
    );
    const tracks = lists.flat();
    tracks.forEach((t) => this.byId.set(t.id, t));
    return { tracks, errors };
  }

  track(id: string) {
    return this.byId.get(id);
  }

  async fileFor(track: MusicTrack): Promise<File> {
    const source = this.sources.find((s) => s.name === track.sourceName);
    if (!source) throw new Error('Unknown music source.');
    return source.getFile(track);
  }
}

export const music = new MusicLibrary();
export const MUSIC_DRAG_TYPE = 'application/x-video-a-and-m-music';
