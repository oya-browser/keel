// The Terminal tab: the lane's own terminal on the computer, live. While it is open here the
// terminal is sized to this screen, and what is typed on the phone's keyboard goes straight to
// it, key by key. Loaded the first time the tab opens.
import { Terminal as Xterm } from "@xterm/xterm";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller, LaneInfo } from "./controller";
import { Spinner } from "./icons";
import { terminalStream, type TerminalState } from "./terminal-stream";
import { Keys } from "./keys";
import { settle } from "./settle";
import { drawAhead } from "./ahead";

/** The size text is drawn at, in CSS pixels: the smallest that reads comfortably on a phone. */
const FONT_PX = 13;
/** Lines kept above the screen. */
const SCROLLBACK = 2000;
/** A changing size (the keyboard sliding up, a rotation) is sent once it has settled. */
const SETTLE_MS = 150;
/** Never asked for: a terminal too small to draw a prompt in. */
const FEWEST = { cols: 20, rows: 6 };
const CTRL_MASK = 0x1f;
/** The terminal's font: one every iPhone and Android has, so what is measured is what is drawn. */
const FONT = "Menlo, ui-monospace, SFMono-Regular, monospace";
/** Characters measured at once, to average out rounding. */
const PROBE = 40;
/** The frame's side padding in CSS pixels (`.term-frame`). */
const FRAME_PAD = 12;
/** The emulator writes its colours and cell sizes as `<style>` elements, which the page's
 *  content policy refuses. Their text is carried into a stylesheet built by script, which the
 *  policy allows, and kept in step as the emulator rewrites them. */
function adoptStyles(host: HTMLElement): () => void {
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const sync = () => sheet.replaceSync([...host.querySelectorAll("style")].map((el) => el.textContent ?? "").join("\n"));
  // A cell in an exact colour carries it as a `style` attribute, which the policy also refuses:
  // the attribute is there and does nothing. Setting the same text through the element's own
  // style is allowed, so a highlighted row is highlighted.
  // What each element's attribute read after it was last applied: setting the style rewrites
  // the attribute, and that echo must not be taken for the emulator asking again.
  const applied = new WeakMap<Element, string>();
  const colour = (el: Element) => {
    const said = el.getAttribute("style");
    if (!(el instanceof HTMLElement) || !said || applied.get(el) === said) return;
    el.style.cssText = said;
    applied.set(el, el.getAttribute("style") ?? "");
  };
  // The sheet is rebuilt only when one of the emulator's `<style>` elements changed. Rebuilt
  // on every change to the screen, as it was, it was most of what made the terminal stutter.
  const isStyle = (node: Node | null) => node instanceof Element && node.tagName === "STYLE";
  const watcher = new MutationObserver((changes) => {
    let styles = false;
    for (const change of changes) {
      if (change.type === "attributes") colour(change.target as Element);
      else if (change.type === "characterData") styles ||= isStyle(change.target.parentNode);
      else {
        styles ||= isStyle(change.target);
        change.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          styles ||= isStyle(node);
          if (node.hasAttribute("style")) colour(node);
          // A row arrives with its cells: only those that carry a colour of their own.
          if (node.firstElementChild) node.querySelectorAll("[style]").forEach(colour);
        });
      }
    }
    if (styles) sync();
  });
  watcher.observe(host, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style"] });
  sync();
  host.querySelectorAll("[style]").forEach(colour);
  return () => {
    watcher.disconnect();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  };
}

/** How wide one character is really drawn, in CSS pixels: measured from text in the terminal's
 *  own font. The emulator's own figure was narrower than an iPhone draws the font, so a grid
 *  worked out from it was a few columns too wide and every long line ran off the right edge. */
function drawnWidth(host: HTMLElement): number {
  const probe = document.createElement("span");
  probe.textContent = "W".repeat(PROBE);
  Object.assign(probe.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre", font: `${FONT_PX}px ${FONT}`, letterSpacing: "0" });
  host.appendChild(probe);
  const wide = probe.getBoundingClientRect().width / PROBE;
  probe.remove();
  return wide;
}

/** The grid that fills `frame`: by the wider of the emulator's cell and the drawn character,
 *  inside the frame's padding, and one column short so the last one is never under the edge. */
function gridFor(frame: HTMLElement, term: Xterm): { cols: number; rows: number } | undefined {
  const screen = frame.querySelector<HTMLElement>(".xterm-screen");
  if (!screen?.offsetWidth || !screen.offsetHeight) return undefined;
  const wide = Math.max(screen.offsetWidth / term.cols, drawnWidth(frame));
  const tall = screen.offsetHeight / term.rows;
  const room = frame.clientWidth - FRAME_PAD * 2;
  return { cols: Math.max(FEWEST.cols, Math.floor(room / wide) - 1), rows: Math.max(FEWEST.rows, Math.floor(frame.clientHeight / tall)) };
}

/** The live terminal and its keyboard controls, attached only while this tab is visible. */
export default function TerminalPane({ app, lane, online }: { app: Controller; lane: LaneInfo; online: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const term = useRef<Xterm | undefined>(undefined);
  const ctrl = useRef(false);
  const [held, setHeld] = useState(false);
  const [state, setState] = useState<TerminalState>("opening");
  const [notice, report] = useState("");
  const [why, setWhy] = useState("");
  const feed = useRef<ReturnType<typeof terminalStream> | undefined>(undefined);
  const [keyboard, setKeyboard] = useState(false);
  const [settled, setSettled] = useState(false);
  const arm = (on: boolean) => ((ctrl.current = on), setHeld(on));
  useEffect(() => {
    const xterm = new Xterm({ fontSize: FONT_PX, fontFamily: FONT, scrollback: SCROLLBACK, cursorBlink: true, theme: { background: "#0a0b0c", foreground: "#ededea", cursor: "#cdee1f" } });
    term.current = xterm;
    const host = frame.current!;
    xterm.open(host);
    const unadopt = adoptStyles(frame.current!);
    // A swipe is the mouse wheel when the program asked for the mouse. A full-screen agent
    // turns mouse reporting on and scrolls its own history on the wheel, and xterm leaves
    // touches alone while that is on: measured, one sets ?1000/1002/1003/1006 and ?1049, so a
    // swipe scrolled nothing on a phone while the wheel scrolled it on the computer. Otherwise
    // xterm's own touch scrolling moves through the scrollback, as before.
    // Each row the finger travels is one wheel step, and the program's redraw is a round trip
    // away, so the screen is moved with the finger at once and the redraw catches up behind it.
    const ahead = drawAhead(xterm, frame.current!);
    let swiped: number | undefined;
    const swipeStart = (event: TouchEvent) => (swiped = event.touches[0]?.clientY);
    const swipe = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || swiped === undefined || xterm.modes.mouseTrackingMode === "none") return;
      const moved = touch.clientY - swiped;
      swiped = touch.clientY;
      if (!moved) return;
      event.preventDefault();
      ahead.drag(moved);
    };
    const swipeEnd = () => ahead.release();
    host.addEventListener("touchstart", swipeStart, { passive: true });
    host.addEventListener("touchmove", swipe, { passive: false });
    host.addEventListener("touchend", swipeEnd, { passive: true });
    host.addEventListener("touchcancel", swipeEnd, { passive: true });
    const typing = xterm.onData((data) => {
      if (ctrl.current && /^[a-zA-Z]$/.test(data)) {
        arm(false);
        feed.current?.raw(String.fromCharCode(data.toLowerCase().charCodeAt(0) & CTRL_MASK));
      } else feed.current?.raw(data.replace(/\r?\n/g, "\r"));
    });
    // Hardware keyboards and some web views focus without resizing the viewport.
    const field = xterm.textarea;
    const focused = () => setKeyboard(true);
    const blurred = () => { setKeyboard(false); arm(false); };
    field?.setAttribute("aria-label", "Terminal input");
    field?.setAttribute("autocapitalize", "off");
    field?.addEventListener("focus", focused);
    field?.addEventListener("blur", blurred);
    // The terminal is sized to this screen, and again whenever the room changes.
    let asked = "";
    let resizing: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      clearTimeout(resizing);
      resizing = setTimeout(() => {
        const grid = frame.current && gridFor(frame.current, xterm);
        if (!grid || `${grid.cols}x${grid.rows}` === asked) return;
        asked = `${grid.cols}x${grid.rows}`;
        feed.current?.resize(grid);
      }, SETTLE_MS);
    };
    const sized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    sized?.observe(frame.current!);
    let disposed = false;
    const shown = settle(() => {
      if (disposed) return;
      xterm.scrollToBottom();
      setSettled(true);
    });
    const stream = terminalStream(app, lane.id, {
      status: report,
      state(next, reason) {
        setState(next);
        setWhy(reason ?? "");
        xterm.options.disableStdin = next !== "live";
        if (next !== "live") {
          xterm.blur();
          setKeyboard(false);
          arm(false);
          clearTimeout(resizing);
          asked = "";
          ahead.stop();
        }
        if (next === "ended") shown.stop();
      },
      reset() { xterm.reset(); },
      size(cols, rows) {
        xterm.resize(cols, rows);
        fit();
        shown.resize();
      },
      output(text) {
        xterm.write(text, () => {
          if (disposed) return;
          shown.output();
          ahead.redrawn();
        });
      },
    });
    feed.current = stream;
    const wake = () => { if (document.visibilityState === "visible") stream.restart(); };
    document.addEventListener("visibilitychange", wake);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", wake);
      stream.close();
      feed.current = undefined;
      shown.stop();
      clearTimeout(resizing);
      field?.removeEventListener("focus", focused);
      field?.removeEventListener("blur", blurred);
      sized?.disconnect();
      typing.dispose();
      unadopt();
      host.removeEventListener("touchstart", swipeStart);
      host.removeEventListener("touchmove", swipe);
      host.removeEventListener("touchend", swipeEnd);
      host.removeEventListener("touchcancel", swipeEnd);
      ahead.stop();
      xterm.dispose();
    };
  }, [app, lane.id]);
  useEffect(() => { feed.current?.restart(); }, [app, lane.id, online]);
  const live = state === "live" && online;
  // Some embedded views update activeElement without firing a focus event. Keep this
  // synchronous with the user gesture so iOS can open its software keyboard.
  const keyboardFocus = (show: boolean) => {
    const current = term.current;
    if (!current || !live) return;
    if (show) current.focus();
    else current.blur();
    setKeyboard(document.activeElement === current.textarea);
  };
  return (
    <div class="pane term-pane">
      {state !== "live" && (
        <div class="term-bar">
          <span class="dim">{state === "opening" ? "Opening the terminal…" : state === "ended" ? "This terminal has ended." : why || "The terminal isn’t open on the computer."}</span>
          {state !== "opening" && <button class="link" onClick={() => online ? feed.current?.restart(true) : app.retry()}>Try again</button>}
        </div>
      )}
      {state === "live" && !settled && <p class="connecting pad term-opening" role="status"><Spinner />Opening the terminal…</p>}
      {live && notice && <button class="term-status" aria-live="polite" onClick={() => report("")}>{notice}</button>}
      <div class={`term-frame${live ? "" : " dimmed"}${settled ? "" : " settling"}`} ref={frame} onClick={() => keyboardFocus(true)} />
      <Keys press={(key) => feed.current?.key(key)} disabled={!live} ctrl={held} setCtrl={arm}
        focused={keyboard} keyboard={keyboardFocus} />
    </div>
  );
}
