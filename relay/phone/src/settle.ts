// Reveal a terminal as soon as xterm parses the first output, even during a continuous replay.
// An empty prompt with only an initial grid must also become focusable.
export const QUIET_MS = 120;
export const CEILING_MS = 200;
// An older desktop sends up to eleven large chunks, spaced out by its live output timer.
// Keep that burst hidden, with a hard limit even on a continuously redrawing terminal.
export const BURST_LIMIT_MS = 700;

/** The initial resize starts the fallback. Neither steady output nor rotation can postpone it. */
export function settle(show: () => void, quiet = QUIET_MS, ceiling = CEILING_MS) {
  let shown = false;
  let streaming = false;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const once = () => {
    if (shown) return;
    shown = true;
    clearTimeout(pause);
    clearTimeout(limit);
    show();
  };
  function resize() {
    if (shown) return;
    limit ??= setTimeout(once, ceiling);
    clearTimeout(pause);
    pause = setTimeout(once, quiet);
  }
  function burst() {
    if (shown) return;
    if (!streaming) {
      streaming = true;
      clearTimeout(limit);
      limit = setTimeout(once, BURST_LIMIT_MS);
    }
    resize();
  }
  return { output: once, resize, burst, stop: once };
}
