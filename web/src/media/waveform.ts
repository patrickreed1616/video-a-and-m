import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { getMedia } from './registry';

/**
 * Audio peaks for the timeline's waveforms: the loudest sample in each 1/PEAKS_PER_SEC slice of a source
 * file, 0..1. Decoded piece by piece with WebCodecs (Mediabunny), so a long video never sits in memory
 * whole; browsers without an audio decoder there fall back to decodeAudioData at a low sample rate.
 * One file is analysed at a time and the result is cached per source.
 */
export const PEAKS_PER_SEC = 50;

const cache = new Map<string, Promise<Float32Array | null>>();
let queue: Promise<unknown> = Promise.resolve();

export function peaksFor(sourceId: string): Promise<Float32Array | null> {
  let p = cache.get(sourceId);
  if (!p) {
    p = queue.then(() => compute(sourceId)).catch(() => null);
    queue = p;
    cache.set(sourceId, p);
  }
  return p;
}

async function compute(sourceId: string): Promise<Float32Array | null> {
  const m = getMedia(sourceId);
  if (!m?.hasAudio || !(m.duration > 0)) return null;
  const out = new Float32Array(Math.ceil(m.duration * PEAKS_PER_SEC) + 1);
  const input = new Input({ source: new BlobSource(m.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (track && (await track.canDecode())) {
      const sink = new AudioBufferSink(track);
      for await (const { buffer, timestamp } of sink.buffers()) addPeaks(out, buffer, timestamp);
      return out;
    }
  } catch {
    out.fill(0); // fall back below
  } finally {
    input.dispose();
  }
  const decoded = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await m.file.arrayBuffer());
  addPeaks(out, decoded, 0);
  return out;
}

function addPeaks(out: Float32Array, buffer: AudioBuffer, start: number) {
  const sr = buffer.sampleRate;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  const len = buffer.length;
  let i = 0;
  while (i < len) {
    const bin = Math.floor((start + i / sr) * PEAKS_PER_SEC);
    if (bin >= out.length) break;
    // Last sample that still falls in this bin.
    const stop = Math.min(len, Math.max(i + 1, Math.ceil(((bin + 1) / PEAKS_PER_SEC - start) * sr)));
    let peak = out[bin] ?? 0;
    for (const data of channels) {
      for (let k = i; k < stop; k++) {
        const v = data[k] < 0 ? -data[k] : data[k];
        if (v > peak) peak = v;
      }
    }
    if (bin >= 0) out[bin] = Math.min(1, peak);
    i = stop;
  }
}

/**
 * Draws the part of `peaks` from source time `from` for `duration` seconds across the canvas, mirrored
 * around the middle. `gain` scales the bars (the clip's volume), so turning a clip down shows.
 */
export function drawWaveform(canvas: HTMLCanvasElement, peaks: Float32Array, from: number, duration: number, gain: number, color: string) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (duration <= 0 || w <= 0) return;
  ctx.fillStyle = color;
  const mid = h / 2;
  const perPx = (duration * PEAKS_PER_SEC) / w;
  for (let x = 0; x < w; x++) {
    const a = Math.floor(from * PEAKS_PER_SEC + x * perPx);
    const b = Math.max(a + 1, Math.floor(from * PEAKS_PER_SEC + (x + 1) * perPx));
    let peak = 0;
    for (let k = Math.max(0, a); k < b && k < peaks.length; k++) if (peaks[k] > peak) peak = peaks[k];
    // Square root lifts quiet passages so speech is visible next to loud music.
    const bar = Math.max(0.5, Math.sqrt(peak) * gain * (mid - 1));
    ctx.fillRect(x, mid - bar, 1, bar * 2);
  }
}
