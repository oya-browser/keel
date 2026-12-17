// iOS sends resize and scroll together while animating its keyboard. Measure once per
// frame so terminal fitting and transcript layout see one consistent viewport.
const KEYBOARD_PX = 120;

/** Keep the message field and final terminal row visible. Preserve scrolling inside panes. */
export function watchViewport(win: Window, root: HTMLElement) {
  const view = win.visualViewport;
  if (!view) return;
  let frame: number | undefined;
  let lastHeight = 0;
  let keyboard: boolean | undefined;
  function fit() {
    frame = undefined;
    // A magnified viewport shrinks without opening a keyboard or changing the terminal grid.
    if (!view || view.scale !== 1) return;
    const height = Math.round(view.height);
    const open = win.innerHeight - height > KEYBOARD_PX;
    const shifted = view.offsetTop || win.scrollY;
    if (lastHeight !== height) root.style.setProperty("--tall", `${height}px`);
    if (keyboard !== open) root.classList.toggle("kb", open);
    lastHeight = height;
    keyboard = open;
    if (shifted) win.scrollTo(0, 0);
  }
  const schedule = () => { frame ??= win.requestAnimationFrame(fit); };
  fit();
  view.addEventListener("resize", schedule);
  view.addEventListener("scroll", schedule);
  return () => {
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    view.removeEventListener("resize", schedule);
    view.removeEventListener("scroll", schedule);
  };
}
