// The Terminal tab: the lane's own terminal on the computer, live. While it is open here the
// terminal is sized to this screen, and what is typed on the phone's keyboard goes straight to
// it, key by key. Loaded the first time the tab opens.
import { Terminal as Xterm } from "@xterm/xterm";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Controller, LaneInfo } from "./controller";
import { Spinner } from "./icons";
import { useStore } from "./store";
import { terminalStream, type TerminalState } from "./terminal-stream";
import { terminalGrid } from "./terminal-grid";
import { TerminalTools } from "./terminal-tools";
import { openTerminal, TerminalRecovery } from "./terminal-recovery";
import { settle } from "./settle";
import { drawAhead } from "./ahead";

// Earlier desktops send history in 24 KiB bursts with no end marker. Let their initial
// large chunks settle behind the same bounded resize fallback as an empty grid.
const LEGACY_BURST = 16 * 1024;

/** The size text is drawn at, in CSS pixels: the smallest that reads comfortably on a phone. */
const FONT_PX = 13;
/** Lines kept above the screen. */
const SCROLLBACK = 2000;
/** A changing size (the keyboard sliding up, a rotation) is sent once it has settled. */
const SETTLE_MS = 150;
const RECEIPT_MS = 1600;
const CTRL_MASK = 0x1f;
/** The terminal's font: one every iPhone and Android has, so what is measured is what is drawn. */
const FONT = "Menlo, ui-monospace, SFMono-Regular, monospace";
/** Characters measured at once, to average out rounding. */
const PROBE = 40;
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
  const box = term.element?.getBoundingClientRect();
  if (!box?.width || !box.height || !screen?.offsetWidth || !screen.offsetHeight) return undefined;
  const wide = Math.max(screen.offsetWidth / term.cols, drawnWidth(frame));
  const tall = screen.offsetHeight / term.rows;
  return terminalGrid(box, wide, tall);
}

/** The live terminal and its keyboard controls, attached only while this tab is visible. */
export default function TerminalPane({ app, lane, online, view }: { app: Controller; lane: LaneInfo; online: boolean; view(): void }) {
  const frame = useRef<HTMLDivElement>(null);
  const term = useRef<Xterm | undefined>(undefined);
  const ctrl = useRef(false);
  const submitting = useStore(app.store, (s) => !!s.open?.sending);
  const [ready, setReady] = useState(false);
  const [held, setHeld] = useState(false);
  const [state, setState] = useState<TerminalState>("opening");
  const [notice, report] = useState("");
  useEffect(() => {
    if (notice !== "Sent to terminal") return;
    const timer = setTimeout(() => report(""), RECEIPT_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const [why, setWhy] = useState("");
  const feed = useRef<ReturnType<typeof terminalStream> | undefined>(undefined);
  const [keyboard, setKeyboard] = useState(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => { if (settled) app.startHistory?.(); }, [settled]);
  const arm = (on: boolean) => ((ctrl.current = on), setHeld(on));
  useEffect(() => {
    const xterm = new Xterm({ fontSize: FONT_PX, fontFamily: FONT, scrollback: SCROLLBACK, cursorBlink: true, theme: { background: "#0a0b0c", foreground: "#ededea", cursor: "#cdee1f" } });
    term.current = xterm;
    const host = frame.current!;
    xterm.open(host);
    const unadopt = adoptStyles(frame.current!);
    const ahead = drawAhead(xterm, host);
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
    let liveGrid = false;
    let resizing: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      clearTimeout(resizing);
      // While replay is hidden, the placeholder occupies the key bar's space. Fitting that
      // rectangle sends a second resize and forces another full redraw as the bar appears.
      if (!liveGrid) return;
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
    let shown: ReturnType<typeof settle> | undefined;
    const nextGrid = () => {
      const grid = settle(() => {
        if (disposed || shown !== grid) return;
        xterm.scrollToBottom();
        setSettled(true);
      });
      return grid;
    };
    const stream = terminalStream(app, lane.id, {
      status: report,
      ready: setReady,
      state(next, reason) {
        setState(next);
        setWhy(reason ?? "");
        liveGrid = next === "live";
        if (liveGrid) fit();
        if (next !== "live") {
          xterm.options.disableStdin = true;
          xterm.blur();
          setKeyboard(false);
          arm(false);
          clearTimeout(resizing);
          asked = "";
          ahead.stop();
        }
        if (next === "ended") shown?.stop();
      },
      reset() {
        clearTimeout(resizing);
        xterm.options.disableStdin = true;
        setSettled(false);
        shown = nextGrid();
        xterm.reset();
      },
      size(cols, rows, waitForOutput) {
        xterm.resize(cols, rows);
        fit();
        if (!waitForOutput) shown?.resize();
      },
      output(text, painted) {
        const grid = shown;
        xterm.write(text, () => {
          if (disposed || grid !== shown) return;
          if (!painted && text.length >= LEGACY_BURST) grid?.burst();
          else grid?.output();
          painted?.();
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
      shown?.stop();
      clearTimeout(resizing);
      field?.removeEventListener("focus", focused);
      field?.removeEventListener("blur", blurred);
      sized?.disconnect();
      typing.dispose();
      unadopt();
      ahead.dispose();
      xterm.dispose();
    };
  }, [app, lane.id]);
  useEffect(() => { feed.current?.restart(); }, [app, lane.id, online]);
  const live = state === "live" && online;
  const writable = live && settled && !submitting;
  useEffect(() => {
    if (term.current) term.current.options.disableStdin = !writable;
  }, [writable]);
  // Some embedded views update activeElement without firing a focus event. Keep this
  // synchronous with the user gesture so iOS can open its software keyboard.
  const keyboardFocus = (show: boolean) => {
    const current = term.current;
    if (!current || !writable) return;
    if (show) current.focus();
    else current.blur();
    setKeyboard(document.activeElement === current.textarea);
  };
  return (
    <div class="pane term-pane">
      {state === "live" && !settled && <p class="connecting pad term-opening" role="status"><Spinner />Opening the terminal…</p>}
      {live && notice && <button class="term-status" aria-live="polite" onClick={() => report("")}>{notice}</button>}
      <div class={`term-frame${live ? "" : " dimmed"}${settled ? "" : " settling"}${!settled && !live ? " unstarted" : ""}`} ref={frame} onClick={() => keyboardFocus(true)} />
      {!live && <TerminalRecovery state={state} online={online} lane={lane} why={why} previous={settled}
        pending={submitting} view={view}
        launch={() => void feed.current?.restore(() => openTerminal(app, lane))}
        reconnect={() => online ? feed.current?.restart(true) : app.retry()} />}
      <TerminalTools key={JSON.stringify([lane.id, lane.wt, lane.agent])}
        app={app} lane={lane} stream={() => feed.current} live={writable} ready={ready} ctrl={held} setCtrl={arm}
        focused={keyboard} keyboard={keyboardFocus} report={report} />
    </div>
  );
}
