// A touch drag over a mouse-aware terminal sends wheel reports. Only the remote program
// knows its history and pinned prompt. Moving the entire grid exposes blank space.
import type { Terminal } from "@xterm/xterm";

const MAX_STEPS = 2;
const TAP_SLOP = 6;
const CLICK_GUARD_MS = 450;

/** Convert a drag into at most one small batch per move. A reversal starts at this position. */
export function wheelMotion(report: (step: number) => void) {
  let distance = 0;
  return {
    drag(px: number, row: number) {
      if (!row || !px) return;
      if (px * distance < 0) distance = 0;
      distance += px;
      const amount = Math.trunc(distance / row);
      distance -= amount * row;
      for (let i = 0; i < Math.min(Math.abs(amount), MAX_STEPS); i++) report(Math.sign(amount));
    },
    stop() { distance = 0; },
  };
}

/** Let xterm encode the report in the mode the application actually requested. */
export function drawAhead(term: Terminal, frame: HTMLElement) {
  let y: number | undefined;
  let first = 0;
  let moved = false;
  let blockedUntil = 0;
  let height = 0;
  let point = { clientX: 0, clientY: 0 };
  const motion = wheelMotion((step) => {
    term.element?.dispatchEvent(new WheelEvent("wheel", {
      ...point, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: -step, bubbles: true, cancelable: true,
    }));
  });
  const start = (e: TouchEvent) => {
    motion.stop();
    moved = e.touches.length !== 1;
    first = y = e.touches[0]?.clientY ?? 0;
    const screen = frame.querySelector<HTMLElement>(".xterm-screen") ?? frame;
    const box = screen.getBoundingClientRect();
    height = box.height / term.rows;
    point = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  };
  const drag = (e: TouchEvent) => {
    if (y === undefined) return;
    if (e.touches.length !== 1) { moved = true; y = undefined; return; }
    const next = e.touches[0].clientY;
    if (!moved && Math.abs(next - first) < TAP_SLOP) return;
    moved = true;
    const delta = next - y;
    y = next;
    // Keep regular shell scrollback native. Only full-screen mouse programs need a wheel.
    if (term.modes.mouseTrackingMode === "none") return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    motion.drag(delta, height);
  };
  const stop = () => {
    if (moved) blockedUntil = Date.now() + CLICK_GUARD_MS;
    y = undefined;
    moved = false;
    motion.stop();
  };
  const suppress = (e: Event) => {
    if (!moved && Date.now() >= blockedUntil) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  frame.addEventListener("touchstart", start, { capture: true, passive: true });
  frame.addEventListener("touchmove", drag, { capture: true, passive: false });
  frame.addEventListener("touchend", stop, true);
  frame.addEventListener("touchcancel", stop, true);
  frame.addEventListener("click", suppress, true);
  frame.addEventListener("mousedown", suppress, true);
  return {
    stop,
    dispose() {
      frame.removeEventListener("touchstart", start, true);
      frame.removeEventListener("touchmove", drag, true);
      frame.removeEventListener("touchend", stop, true);
      frame.removeEventListener("touchcancel", stop, true);
      frame.removeEventListener("click", suppress, true);
      frame.removeEventListener("mousedown", suppress, true);
    },
  };
}
