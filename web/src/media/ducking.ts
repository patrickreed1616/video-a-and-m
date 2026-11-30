import { type Project, clipEnd, projectDuration } from '../model/types';
import { getMedia } from './registry';

/**
 * "Duck music under voice": finds speech (or any loud sound) in the video clips' own audio, on this
 * device, and builds a smooth gain curve that dips the music while it plays. The same curve drives
 * the live preview and the export mix.
 */
export const DUCK_RATE = 20; // envelope samples per second (50 ms)
export const DUCK_GAIN = 0.28; // ≈ -11 dB while someone talks
const ATTACK = 0.25; // s to duck down (starts this much before the voice: look-ahead)
const RELEASE = 0.7; // s to come back up
const HOLD = 0.45; // gaps shorter than this between words stay ducked
const MIN_RUN = 0.15; // ignore blips shorter than this
const ANALYSIS_RATE = 16_000;

/** Voice activity per 50 ms frame of a source file (1 = voice/loud). */
const analyses = new Map<string, Promise<Uint8Array | null>>();

async function analyze(sourceId: string): Promise<Uint8Array | null> {
  const m = getMedia(sourceId);
  if (!m?.hasAudio) return null;
  let decoded: AudioBuffer;
  try {
    decoded = await new OfflineAudioContext(1, 1, ANALYSIS_RATE).decodeAudioData(await m.file.arrayBuffer());
  } catch {
    return null;
  }
  // Keep the speech band (≈250 Hz–3.4 kHz) so rumble, hiss and bass don't count as voice.
  const ctx = new OfflineAudioContext(1, decoded.length, ANALYSIS_RATE);
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 250;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3400;
  src.connect(hp).connect(lp).connect(ctx.destination);
  src.start();
  const band = (await ctx.startRendering()).getChannelData(0);

  const hop = ANALYSIS_RATE / DUCK_RATE;
  const frames = Math.ceil(band.length / hop);
  const db = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const a = f * hop;
    const b = Math.min(band.length, a + hop);
    for (let i = a; i < b; i++) sum += band[i] * band[i];
    db[f] = 10 * Math.log10(sum / Math.max(1, b - a) + 1e-12);
  }
  // Adaptive threshold: 10 dB over the clip's noise floor (15th percentile), never below -50 dBFS.
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(sorted.length * 0.15)] ?? -100;
  const threshold = Math.max(floor + 10, -50);
  const out = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) out[f] = db[f] > threshold ? 1 : 0;
  // Remove blips, then bridge short pauses between words.
  const minRun = Math.round(MIN_RUN * DUCK_RATE);
  for (let f = 0; f < frames;) {
    if (!out[f]) { f++; continue; }
    let e = f;
    while (e < frames && out[e]) e++;
    if (e - f < minRun) out.fill(0, f, e);
    f = e;
  }
  const hold = Math.round(HOLD * DUCK_RATE);
  for (let f = 0; f < frames;) {
    if (out[f]) { f++; continue; }
    let e = f;
    while (e < frames && !out[e]) e++;
    if (f > 0 && e < frames && e - f <= hold) out.fill(1, f, e);
    f = e;
  }
  return out;
}

export function analyzeSource(sourceId: string) {
  let p = analyses.get(sourceId);
  if (!p) {
    p = analyze(sourceId).catch(() => null);
    analyses.set(sourceId, p);
  }
  return p;
}

/** Analyses every video source in the project (cached), then returns the music gain curve. */
export async function duckEnvelope(project: Project): Promise<Float32Array> {
  const ids = [...new Set(project.videoClips.map((c) => c.sourceId))];
  const voice = new Map<string, Uint8Array | null>();
  await Promise.all(ids.map(async (id) => voice.set(id, await analyzeSource(id))));
  return buildEnvelope(project, voice);
}

export function buildEnvelope(project: Project, voice: Map<string, Uint8Array | null>): Float32Array {
  const n = Math.max(2, Math.ceil(projectDuration(project) * DUCK_RATE) + 1);
  const active = new Uint8Array(n);
  for (const c of project.videoClips) {
    const v = voice.get(c.sourceId);
    if (!v || c.volume <= 0) continue;
    const a = Math.floor(c.timelineStart * DUCK_RATE);
    const b = Math.min(n, Math.ceil(clipEnd(c) * DUCK_RATE));
    for (let f = a; f < b; f++) {
      const sf = Math.floor((c.sourceStart + f / DUCK_RATE - c.timelineStart) * DUCK_RATE);
      if (v[sf]) active[f] = 1;
    }
  }
  // Look-ahead so the music is already down when the voice starts.
  const look = Math.round(ATTACK * DUCK_RATE);
  const target = new Float32Array(n).fill(1);
  for (let f = 0; f < n; f++) if (active[f]) for (let k = Math.max(0, f - look); k <= f; k++) target[k] = DUCK_GAIN;
  // Smooth ramps: limited slope down (attack) and up (release).
  const down = (1 - DUCK_GAIN) / Math.max(1, ATTACK * DUCK_RATE);
  const up = (1 - DUCK_GAIN) / Math.max(1, RELEASE * DUCK_RATE);
  const env = new Float32Array(n);
  let g = target[0];
  for (let f = 0; f < n; f++) {
    const t = target[f];
    g = t < g ? Math.max(t, g - down) : Math.min(t, g + up);
    env[f] = g;
  }
  return env;
}

export function envelopeAt(env: Float32Array | null, t: number): number {
  if (!env || !env.length) return 1;
  const x = t * DUCK_RATE;
  const i = Math.floor(x);
  if (i >= env.length - 1) return env[env.length - 1];
  if (i < 0) return env[0];
  return env[i] + (env[i + 1] - env[i]) * (x - i);
}

/** Keeps a current envelope for the live preview, recomputed when the video track changes. */
class DuckingPreview {
  env: Float32Array | null = null;
  status: 'off' | 'analyzing' | 'ready' = 'off';
  private key: unknown = null;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  update(project: Project) {
    if (!project.duckMusic) {
      if (this.status !== 'off') { this.status = 'off'; this.env = null; this.key = null; this.emit(); }
      return;
    }
    const key = project.videoClips;
    if (key === this.key) return;
    this.key = key;
    this.status = 'analyzing';
    this.emit();
    duckEnvelope(project).then((env) => {
      if (this.key !== key) return;
      this.env = env;
      this.status = 'ready';
      this.emit();
    });
  }

  /** Music gain multiplier at t (1 when ducking is off or still analysing). */
  gainAt(t: number) {
    return this.status === 'ready' ? envelopeAt(this.env, t) : 1;
  }

  private emit() { this.listeners.forEach((l) => l()); }
}

export const duckingPreview = new DuckingPreview();
