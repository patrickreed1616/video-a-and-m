/**
 * Coalesces bursts of pointer events into at most one update per animation frame (the latest wins).
 * `flush()` runs a pending update immediately, e.g. on pointerup, so the final position is never lost.
 */
export function rafCoalesce() {
  let pending: (() => void) | null = null;
  let id = 0;
  const run = () => { id = 0; const f = pending; pending = null; f?.(); };
  return {
    schedule(fn: () => void) { pending = fn; if (!id) id = requestAnimationFrame(run); },
    flush() { if (id) cancelAnimationFrame(id); run(); },
    cancel() { if (id) cancelAnimationFrame(id); id = 0; pending = null; },
  };
}
