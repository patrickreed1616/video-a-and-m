import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { addMusic, toast } from '../actions';
import { store } from '../model/store';
import { timecode } from '../model/types';
import {
  catalog, type EnergyId, type GenreId, MUSIC_DRAG_TYPE, type MoodId, type MusicTrack, music, musicBaseUrl,
} from '../music/musicLibrary';
import { CreditsDialog } from './CreditsDialog';
import { Icon } from './Icon';

type Tab = 'library' | 'mine';

function toggle<T>(set: Set<T>, v: T) {
  const next = new Set(set);
  if (next.has(v)) next.delete(v); else next.add(v);
  return next;
}

function Chips<T extends string>({ label, options, value, onChange, counts }: {
  label: string; options: { id: T; label: string }[]; value: Set<T>; onChange: (v: Set<T>) => void; counts: Map<T, number>;
}) {
  return (
    <div class="chip-row" role="group" aria-label={label}>
      <span class="chip-label">{label}</span>
      {options.map((o) => (
        <button key={o.id} type="button" class={`chip ${value.has(o.id) ? 'on' : ''}`} aria-pressed={value.has(o.id)}
          data-filter={`${label.toLowerCase()}:${o.id}`} onClick={() => onChange(toggle(value, o.id))}>
          {o.label}<span class="chip-count">{counts.get(o.id) ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

export function MusicSidebar() {
  const [tab, setTab] = useState<Tab>('library');
  const [all, setAll] = useState<MusicTrack[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [genres, setGenres] = useState<Set<GenreId>>(new Set());
  const [moods, setMoods] = useState<Set<MoodId>>(new Set());
  const [energies, setEnergies] = useState<Set<EnergyId>>(new Set());
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [credits, setCredits] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const hosted = !!musicBaseUrl();

  const refresh = async () => {
    const r = await music.search('');
    setAll(r.tracks);
    setErrors(r.errors);
  };
  useEffect(() => { refresh(); return () => audio.current?.pause(); }, []);

  const library = useMemo(() => all.filter((t) => t.sourceName === music.catalog.name), [all]);
  const mine = useMemo(() => all.filter((t) => t.sourceName === music.user.name), [all]);

  // Each filter group narrows the others' counts, so a chip's number is what you'd get by turning it on.
  const pass = (t: MusicTrack, skip?: 'g' | 'm' | 'e') =>
    (skip === 'g' || !genres.size || genres.has(t.genreId!)) &&
    (skip === 'm' || !moods.size || moods.has(t.mood!)) &&
    (skip === 'e' || !energies.size || energies.has(t.energy!));
  const shown = library.filter((t) => pass(t));
  const count = <K extends string>(key: 'genreId' | 'mood' | 'energy', skip: 'g' | 'm' | 'e') => {
    const m = new Map<K, number>();
    for (const t of library) if (pass(t, skip)) m.set(t[key] as K, (m.get(t[key] as K) ?? 0) + 1);
    return m;
  };
  const filtered = genres.size + moods.size + energies.size > 0;

  const stopPreview = () => { audio.current?.pause(); audio.current = null; setPreviewing(null); };
  const togglePreview = async (t: MusicTrack) => {
    if (previewing === t.id) return stopPreview();
    stopPreview();
    try {
      let src = t.previewUrl ?? null;
      if (!src && t.sourceName === music.user.name) src = URL.createObjectURL(await music.fileFor(t));
      if (!src) return toast('Preview plays once this track is hosted (ccMixter doesn’t allow streaming from other sites).');
      const a = new Audio(src);
      a.preload = 'auto';
      a.onended = () => setPreviewing((p) => (p === t.id ? null : p));
      audio.current = a;
      setPreviewing(t.id);
      await a.play();
    } catch (e) {
      setPreviewing(null);
      toast(`Couldn’t preview “${t.title}”: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    await music.user.add([...files]);
    await refresh();
    setTab('mine');
  };

  const dragProps = (t: MusicTrack) => ({
    draggable: t.available,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer?.setData(MUSIC_DRAG_TYPE, t.id);
      e.dataTransfer?.setData('text/plain', t.title);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
    },
  });

  const card = (t: MusicTrack) => {
    const canPreview = !!t.previewUrl || t.sourceName === music.user.name;
    return (
      <li key={t.id} class={`music-card g-${t.genreId ?? 'mine'} ${t.available ? '' : 'unhosted'} ${previewing === t.id ? 'playing' : ''}`}
        data-track={t.id} {...dragProps(t)}
        title={t.available ? 'Drag onto the audio track, or press + to add at the playhead' : 'Not hosted yet: browse and preview only'}>
        <div class="card-art">
          <button type="button" class="card-play" onClick={() => togglePreview(t)} disabled={!canPreview}
            aria-label={previewing === t.id ? `Stop ${t.title}` : `Preview ${t.title}`}
            title={canPreview ? 'Preview' : 'Preview available once hosted'}>
            <Icon name={previewing === t.id ? 'stop' : 'play'} size={14} />
          </button>
          <span class="card-dur">{t.duration > 0 ? timecode(t.duration).replace(/\.\d+$/, '') : ''}</span>
          {!!t.stemCount && <span class="card-badge" title={`${t.stemCount} stem files (see Credits for the links)`}>stems</span>}
        </div>
        <div class="card-title" title={t.title}>{t.title}</div>
        <div class="card-artist" title={t.artist}>{t.artist}</div>
        <div class="card-tags">
          {t.mood && <span class={`tag m-${t.mood}`}>{t.mood}</span>}
          {t.energy && <span class={`tag e-${t.energy}`}>{t.energy}</span>}
          <span class="grow" />
          {t.available && (
            <button type="button" class="icon-btn tiny" title="Add at playhead" aria-label={`Add ${t.title} at playhead`}
              onClick={() => addMusic(t, store.get().playhead)}><Icon name="plus" size={13} /></button>
          )}
          {t.sourceName === music.user.name && (
            <button type="button" class="icon-btn tiny" title="Remove from my audio" aria-label="Remove"
              onClick={async () => { await music.user.remove(t.id); refresh(); }}><Icon name="x" size={12} /></button>
          )}
        </div>
      </li>
    );
  };

  return (
    <aside class="sidebar" aria-label="Music library">
      <div class="sidebar-head">
        <div class="seg" role="tablist">
          <button role="tab" type="button" class={tab === 'library' ? 'on' : ''} aria-selected={tab === 'library'} onClick={() => setTab('library')}>
            <Icon name="grid" size={13} /> Library <span class="chip-count">{library.length}</span>
          </button>
          <button role="tab" type="button" class={tab === 'mine' ? 'on' : ''} aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>
            My audio <span class="chip-count">{mine.length}</span>
          </button>
        </div>
        <button type="button" class="btn small" onClick={() => setCredits(true)} title="Music credits (attribution)">
          <Icon name="info" size={14} /> Credits
        </button>
      </div>

      {tab === 'library' ? (
        <>
          <div class="filters">
            <Chips label="Genre" options={catalog.genres} value={genres} onChange={setGenres} counts={count<GenreId>('genreId', 'g')} />
            <Chips label="Mood" options={catalog.moods.map((m) => ({ ...m, label: m.label.split(' / ')[0] }))} value={moods} onChange={setMoods} counts={count<MoodId>('mood', 'm')} />
            <Chips label="Energy" options={catalog.energies} value={energies} onChange={setEnergies} counts={count<EnergyId>('energy', 'e')} />
          </div>
          <div class="grid-status small muted">
            <span data-testid="music-count">{shown.length} of {library.length} tracks</span>
            {filtered && <button type="button" class="link" onClick={() => { setGenres(new Set()); setMoods(new Set()); setEnergies(new Set()); }}>Clear filters</button>}
          </div>
          {!hosted && (
            <p class="notice small">
              Audio isn’t hosted yet (waiting for track-list review). Browse, filter and read credits now; Kevin MacLeod
              tracks preview from incompetech.com. Dragging onto the timeline turns on once the files are uploaded.
            </p>
          )}
          <ul class="music-grid">{shown.map(card)}</ul>
          {shown.length === 0 && <p class="muted small">No tracks match those filters.</p>}
        </>
      ) : (
        <>
          <button type="button" class="btn" onClick={() => fileInput.current?.click()} title="Add your own royalty-free audio files (kept on this device)">
            <Icon name="plus" size={14} /> Add audio files
          </button>
          <ul class="music-grid">{mine.map(card)}</ul>
          {mine.length === 0 && <p class="muted small">Files you add stay on this device. Only use audio you have the rights to.</p>}
        </>
      )}
      <input ref={fileInput} type="file" accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac" multiple hidden
        onChange={(e) => { addFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ''; }} />
      {errors.map((m) => <p key={m} class="warn small">{m}</p>)}
      <p class="muted small foot">All library music is CC BY: credit it in your video description (see Credits).</p>
      {credits && <CreditsDialog onClose={() => setCredits(false)} />}
    </aside>
  );
}
