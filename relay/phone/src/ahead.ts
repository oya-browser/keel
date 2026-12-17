// Scrolling a full-screen terminal program from a phone, drawn ahead of the program.
//
// A swipe over a program that reports the mouse is wheel steps sent to the computer, and the
// program's redraw is a round trip away: the screen moved a beat after the finger. So the
// screen is moved with the finger at once, and each redraw that arrives is read for how far
// the program really scrolled, which is taken off what is still drawn ahead.
import type { Terminal } from "@xterm/xterm";

/** How long steps the program has not redrawn are held ahead: a program at the top of its
 *  history never scrolls, and the screen goes back to where the program has it. */
export const AHEAD_MS = 700;
/** How a screen drawn ahead goes back when the program did not scroll that far. */
const EASE_BACK = "transform 0.15s ease-out";
/** A redraw is taken for a scroll only when at least this many rows line up. */
const LINED_UP = 3;

export interface Ahead {
  /** The finger moved `px` down (negative: up). */
  drag(px: number): void;
  /** The finger lifted: a part-row is let go. */
  release(): void;
  /** Output was drawn: read how far the program scrolled. */
  redrawn(): void;
  stop(): void;
}

/** The rows on screen, as text. */
function rowsOf(term: Terminal): string[] {
  const buffer = term.buffer.active;
  const rows: string[] = [];
  for (let i = 0; i < term.rows; i++) rows.push(buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? "");
  return rows;
}

/** How many rows `after` is `before` moved down by (negative: up), within `most`, or 0. */
export function movedBy(before: string[], after: string[], most: number): number {
  const lined = (by: number) => {
    let n = 0;
    for (let i = Math.max(0, -by); i < before.length && i + by < after.length; i++) if (before[i] && before[i] === after[i + by]) n++;
    return n;
  };
  const still = lined(0);
  let best = 0;
  let bestLined = Math.max(still, LINED_UP - 1);
  for (let by = 1; by <= Math.min(Math.abs(most), before.length); by++) {
    const step = Math.sign(most) * by;
    const n = lined(step);
    if (n > bestLined) (best = step), (bestLined = n);
  }
  return best;
}

export function drawAhead(term: Terminal, frame: HTMLElement): Ahead {
  const screen = () => frame.querySelector<HTMLElement>(".xterm-screen");
  const rowPx = () => (screen()?.clientHeight ?? 0) / term.rows;
  let carried = 0; // pixels the finger moved that are not yet a whole step
  let pending = 0; // steps sent that no redraw has shown yet; positive scrolls back
  let before: string[] = [];
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  // Let go of steps the program never drew (the end of its history): eased back, not jumped.
  const draw = (eased = false) => {
    const el = screen();
    if (!el) return;
    el.style.transition = eased ? EASE_BACK : "";
    const most = el.clientHeight / 3;
    const px = Math.max(-most, Math.min(most, pending * rowPx() + carried));
    el.style.transform = px ? `translateY(${px}px)` : "";
  };
  const hold = () => {
    clearTimeout(giveUp);
    giveUp = setTimeout(() => ((pending = 0), draw(true)), AHEAD_MS);
  };
  // A wheel step at the frame's middle, which a screen drawn ahead still covers.
  const wheel = (step: number) => {
    const box = frame.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    term.element?.dispatchEvent(new WheelEvent("wheel", { deltaY: -step, deltaMode: WheelEvent.DOM_DELTA_LINE, ...at, bubbles: true, cancelable: true }));
  };
  return {
    drag(px) {
      const row = rowPx();
      if (!row) return;
      if (!pending) before = rowsOf(term);
      carried += px;
      while (Math.abs(carried) >= row) {
        const step = Math.sign(carried);
        carried -= step * row;
        pending += step;
        wheel(step);
      }
      hold();
      draw();
    },
    release() {
      carried = 0;
      draw();
    },
    redrawn() {
      if (!pending) return;
      const after = rowsOf(term);
      const moved = movedBy(before, after, pending);
      pending -= moved;
      // Output unrelated to the swipe must not keep an unacknowledged offset alive forever.
      if (moved) hold();
      draw();
      before = after;
    },
    stop() {
      clearTimeout(giveUp);
      pending = carried = 0;
      draw();
    },
  };
}
