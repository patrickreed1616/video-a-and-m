import { useState } from 'preact/hooks';
import { useStore } from '../model/store';
import { type CatalogTrack, catalog, genreLabel, musicBaseUrl } from '../music/musicLibrary';
import { Icon } from './Icon';

/** Credits are generated from src/music/catalog.json, so they always match what the app ships. */
export function creditText(tracks: CatalogTrack[]) {
  return tracks.map((t) => t.credit).join('\n\n');
}

export function CreditsDialog({ onClose }: { onClose: () => void }) {
  const usedIds = useStore((s) => s.project.audioClips.map((c) => c.sourceId));
  const used = catalog.tracks.filter((t) => usedIds.includes(`music:catalog:${t.id}`));
  const [scope, setScope] = useState<'project' | 'all'>(used.length ? 'project' : 'all');
  const list = scope === 'project' ? used : catalog.tracks;
  const text = creditText(list);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Music credits\n\n${text}\n`], { type: 'text/plain' }));
    a.download = scope === 'project' ? 'music-credits.txt' : 'music-library-credits.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div class="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="modal credits" role="dialog" aria-label="Music credits">
        <div class="modal-head">
          <h2>Music credits</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" size={14} /></button>
        </div>
        <p class="muted small">
          Every library track is licensed CC BY (3.0 or 4.0): you may use it in videos, including monetized YouTube videos,
          as long as you credit it. Paste these lines into your video description.
        </p>
        <div class="seg">
          <button type="button" class={scope === 'project' ? 'on' : ''} onClick={() => setScope('project')}>In this project ({used.length})</button>
          <button type="button" class={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Whole library ({catalog.tracks.length})</button>
        </div>
        {list.length === 0 ? (
          <p class="muted small">No library tracks on the timeline yet.</p>
        ) : (
          <ol class="credit-list">
            {list.map((t) => (
              <li key={t.id}>
                <div><strong>{t.title}</strong> · {t.artist}{t.featuring ? ` (ft. ${t.featuring})` : ''}</div>
                <div class="muted small">
                  {genreLabel(t.genre)} · <a href={t.licenseUrl} target="_blank" rel="noopener">{t.license}</a> ·{' '}
                  <a href={t.sourceUrl} target="_blank" rel="noopener">{t.source === 'incompetech' ? 'incompetech.com' : 'ccMixter'}</a>
                  {t.stems.length > 0 && (
                    <> · stems:{' '}
                      {t.stems.map((s, i) => (
                        <span key={s.file}>{i > 0 && ', '}{musicBaseUrl()
                          ? <a href={`${musicBaseUrl()}/${s.file.split('/').map(encodeURIComponent).join('/')}`} target="_blank" rel="noopener" download>{s.name}</a>
                          : s.name}</span>
                      ))}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
        <div class="modal-actions">
          <button type="button" class="btn" onClick={download} disabled={!list.length}><Icon name="export" size={14} /> Download .txt</button>
          <button type="button" class="btn primary" onClick={copy} disabled={!list.length}>{copied ? 'Copied' : 'Copy credits'}</button>
        </div>
      </div>
    </div>
  );
}
