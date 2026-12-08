import { render } from 'preact';
import { App } from './App';
import { importFiles } from './actions';
import './fonts/fonts.css';
import './styles.css';

render(<App />, document.getElementById('app')!);

// "Open with Video A&M" from the OS when installed (File Handling API, Chromium only).
interface LaunchParams { files: FileSystemFileHandle[] }
const lq = (window as unknown as { launchQueue?: { setConsumer(fn: (p: LaunchParams) => void): void } }).launchQueue;
lq?.setConsumer(async (params) => {
  if (!params.files.length) return;
  importFiles(await Promise.all(params.files.map(async (handle) => ({ file: await handle.getFile(), handle }))));
});

// Test hook for the headless smoke tests: only with ?debug in the URL.
if (new URLSearchParams(location.search).has('debug')) {
  Promise.all([import('./model/store'), import('./media/ducking'), import('./media/previewEngine'), import('./model/persist'), import('./media/exporter')]).then(([s, d, p, ps, ex]) => {
    (window as unknown as Record<string, unknown>).__vam = { store: s.store, ducking: d.duckingPreview, preview: p.preview, persist: ps, exporter: ex };
  });
}
