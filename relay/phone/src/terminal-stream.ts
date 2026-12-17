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
const NO_TERMINAL = 409;

/** Only a live grid accepts keys. Ended terminals wait for explicit user action. */
export type TerminalState = "opening" | "restoring" | "live" | "ended" | "missing" | "closed";

interface Screen {
  state(value: TerminalState, why?: string): void;
  status?(message: string): void;
  ready?(idle: boolean): void;
  size(cols: number, rows: number, waitForOutput?: boolean): void;
  reset(): void;
  output(text: string, painted?: () => void): void;
}

/** Decode base64 terminal bytes separately from UTF-8 so split characters are preserved. */
function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Keep a single current watch across wake, reconnect, manual retry and tab removal. */
export function terminalStream(app: Pick<Controller, "watch" | "term" | "store" | "pendingInput">, lane: string, screen: Screen) {
  const scope = app.store.get().open?.scope ?? "";
  const current = () => app.store.get().open?.scope === scope && app.store.get().status.kind === "online";
  // The outbox lives across watches, tab changes and a fresh visit to the same lane.
  const writable = () => current() && !app.store.get().open?.sending;
  let input: ReturnType<typeof terminalInput> | undefined;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let attempts = 0;
  let ended = false;
  let missing = false;
  let restoring = false;
  let awaitingOutput = false;
  let outstanding: Promise<boolean> | undefined;

  const recovery = () => app.store.get().recovering?.get(scope);
  function guard(value?: true | Promise<void>) {
    if (recovery() === value) return;
    const recovering = new Map(app.store.get().recovering);
    if (value) recovering.set(scope, value);
    else recovering.delete(scope);
    app.store.set({ recovering });
  }

  async function post(act: { raw: string } | { key: string }) {
    if (!writable()) return false;
    const sent = outstanding = app.term(act);
    try { return await sent; }
    finally { if (outstanding === sent) outstanding = undefined; }
  }

  function close() {
    generation++;
    missing = restoring = false;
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
    // An old write is never replayed. A new watch waits for its outcome, even on a new tab.
    const pending = recovery();
    awaitingOutput = !!pending;
    const key = outstanding ?? app.pendingInput;
    const prior = key ?? (pending === true ? undefined : pending);
    if (prior) {
      screen.ready?.(false);
      if (key) screen.status?.("Input unconfirmed. Check the terminal.");
      const resume = () => { if (id === generation) start(); };
      void prior.then(resume, resume);
      return;
    }
    let established: number | undefined;
    const decoder = new TextDecoder();
    // A newly spawned CLI can fail after allocating its grid. Wait for output from this
    // watch to reach the emulator before accepting a single key, even after a reconnect.
    if (awaitingOutput) timer = setTimeout(() => lost("No terminal output yet. Reconnect to check again."), REQUEST_MS);
    const painted = () => {
      if (id !== generation || !current() || !awaitingOutput || !input || recovery() !== true) return;
      clearTimeout(timer);
      awaitingOutput = false;
      guard();
      screen.ready?.(true);
      screen.state("live");
    };
    const each = (event: ServerEvent) => {
      if (id !== generation) return;
      if (event.event === "ended") {
        ended = true;
        close();
        missing = true;
        guard(true);
        return screen.state("ended");
      }
      if (event.event === "size") {
        const size = JSON.parse(event.data) as { cols: number; rows: number };
        if (!input) {
          screen.reset();
          input = terminalInput(post, lost, screen.status, screen.ready);
          screen.ready?.(!awaitingOutput);
          established = Date.now();
        }
        screen.size(size.cols, size.rows, awaitingOutput);
        if (!awaitingOutput) screen.state("live");
      } else if (event.event === "reset") {
        decoder.decode();
        screen.reset();
      } else if (event.event === "out") {
        const text = plain(decoder.decode(bytes(event.data), { stream: true }));
        if (awaitingOutput && text && input) screen.output(text, painted);
        else screen.output(text);
      }
    };
    stop = app.watch(`/api/term/watch?lane=${encodeURIComponent(lane)}`, each, (why, retryable, status) => {
      if (id !== generation) return;
      if (status === NO_TERMINAL) {
        close();
        missing = true;
        guard(true);
        return screen.state("missing");
      }
      if (established !== undefined && Date.now() - established >= REQUEST_MS) attempts = 0;
      lost(why, retryable);
    });
  }

  return {
    close,
    async restore(request: () => Promise<void>) {
      if (!missing || !writable()) return;
      const prior = outstanding ?? app.pendingInput;
      close();
      const id = generation;
      ended = false;
      restoring = true;
      screen.state("restoring");
      try {
        if (prior) await prior.catch(() => false);
        if (id !== generation) return;
        if (!writable()) return lost("Check this lane before reconnecting.");
        const launch = request();
        guard(launch);
        try { await launch; }
        finally { if (recovery() === launch) guard(true); }
        if (id !== generation || !current()) return;
        attempts = 0;
        screen.state("opening");
        start();
      } catch (error) {
        if (id !== generation) return;
        restoring = false;
        screen.state("closed", error instanceof Error ? error.message : "Check this lane on your computer.");
      }
    },
    restart(manual = false) {
      if (restoring && current()) return;
      if (ended && !manual) return;
      ended = false;
      attempts = 0;
      screen.state("opening");
      start();
    },
    raw(raw: string) { if (raw && !awaitingOutput && writable()) input?.push({ raw }); },
    message(submit: () => Promise<boolean>) {
      return !awaitingOutput && writable() && input ? input.message(submit) : Promise.resolve(false);
    },
    key(key: string) { if (!awaitingOutput && writable()) input?.push({ key }); },
    resize(grid: { cols: number; rows: number }) {
      if (!input || !current()) return;
      const id = generation;
      void app.term({ resize: grid }).then((ok) => {
        if (!ok && id === generation) lost("Couldn’t resize this terminal.");
      });
    },
  };
}
