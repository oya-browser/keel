// One terminal screen survives a dropped watch. Each new watch owns a fresh decoder and input
// writer and replaces the old pixels only when a replacement grid actually arrives.
import type { Controller } from "./controller";
import { REQUEST_MS } from "./api";
import { plain } from "./glyphs";
import { terminalInput } from "./terminal-input";
import type { ServerEvent } from "./sse";

const RETRY_MS = 750;
const RETRIES = 3;
const JITTER = 0.2;

/** Only a live grid accepts keys. Ended terminals wait for explicit user action. */
export type TerminalState = "opening" | "live" | "ended" | "closed";

interface Screen {
  state(value: TerminalState, why?: string): void;
  status?(message: string): void;
  size(cols: number, rows: number): void;
  reset(): void;
  output(text: string): void;
}

/** Decode base64 terminal bytes separately from UTF-8 so split characters are preserved. */
function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Keep a single current watch across wake, reconnect, manual retry and tab removal. */
export function terminalStream(app: Pick<Controller, "watch" | "term" | "store">, lane: string, screen: Screen) {
  const scope = app.store.get().open?.scope;
  const current = () => app.store.get().open?.scope === scope && app.store.get().status.kind === "online";
  let input: ReturnType<typeof terminalInput> | undefined;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let attempts = 0;
  let ended = false;

  function close() {
    generation++;
    clearTimeout(timer);
    if (input?.sending) screen.status?.("Input unconfirmed. Check the terminal.");
    input?.close();
    input = undefined;
    stop?.();
    stop = undefined;
  }
  function lost(why?: string, retryable?: boolean) {
    close();
    screen.state("closed", why);
    if (!retryable || attempts >= RETRIES) return;
    const delay = RETRY_MS * 2 ** attempts++ * (1 + Math.random() * JITTER);
    timer = setTimeout(start, delay);
  }
  function start() {
    close();
    if (!current()) return screen.state("closed", "Terminal disconnected.");
    const id = generation;
    let established: number | undefined;
    const decoder = new TextDecoder();
    const each = (event: ServerEvent) => {
      if (id !== generation) return;
      if (event.event === "ended") {
        ended = true;
        close();
        return screen.state("ended");
      }
      if (event.event === "size") {
        const size = JSON.parse(event.data) as { cols: number; rows: number };
        if (!input) {
          screen.reset();
          input = terminalInput((act) => current() ? app.term(act) : Promise.resolve(false), lost, screen.status);
          established = Date.now();
        }
        screen.size(size.cols, size.rows);
        screen.state("live");
      } else if (event.event === "reset") {
        decoder.decode();
        screen.reset();
      } else if (event.event === "out") screen.output(plain(decoder.decode(bytes(event.data), { stream: true })));
    };
    stop = app.watch(`/api/term/watch?lane=${encodeURIComponent(lane)}`, each, (why, retryable) => {
      if (id !== generation) return;
      if (established !== undefined && Date.now() - established >= REQUEST_MS) attempts = 0;
      lost(why, retryable);
    });
  }

  return {
    close,
    restart(manual = false) {
      if (ended && !manual) return;
      ended = false;
      attempts = 0;
      screen.state("opening");
      start();
    },
    raw(raw: string) { if (raw && current()) input?.push({ raw }); },
    key(key: string) { if (current()) input?.push({ key }); },
    resize(grid: { cols: number; rows: number }) {
      if (!input || !current()) return;
      const id = generation;
      void app.term({ resize: grid }).then((ok) => {
        if (!ok && id === generation) lost("Couldn’t resize this terminal.");
      });
    },
  };
}
