// One writer owns the PTY. Never replay input. The most recent small wheel batch is
// replaceable, while a message with photos is exclusive through the desktop's Enter.
import { utf8 } from "./bytes";
import { beforeSend } from "./speak";

type Input = { raw: string } | { key: string };
type Item = { input: Input; wheels: number; bytes: number; direction: number };
const MAX_RAW = 16 * 1024;
const MAX_PENDING = 32;
const SLOW_MS = 150;
const SENT_MS = 950;
/** Match the computer's paste timeout so a program never sees a quick Enter as part of a paste. */
const SUBMIT_GAP = 80;
/** The daemon paces wheel packets at 45ms per step. Keep only one unsent batch. */
const WHEEL_BATCH = 2;
const WHEEL = /^\x1b\[<(6[45]);\d+;\d+M$/;
const submits = (input: Input) => "key" in input ? input.key === "enter" : /[\r\n]/.test(input.raw);

/** A writer belongs to a single live terminal stream. Closing discards its unsent tail. */
export function terminalInput(send: (input: Input) => Promise<boolean>, failed: (why: string) => void,
  status?: (message: string) => void, ready?: (idle: boolean) => void) {
  const pending: Item[] = [];
  let busy = false;
  let typing = false;
  let closed = false;
  let sending = false;
  let locked = false;
  let afterPaste = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gap: ReturnType<typeof setTimeout> | undefined;

  function submitting() {
    beforeSend();
    clearTimeout(timer);
    sending = true;
    timer = setTimeout(() => status?.("Sending…"), SLOW_MS);
  }
  function submitted() {
    clearTimeout(timer);
    sending = false;
    status?.("Enter sent");
    timer = setTimeout(() => status?.(""), SENT_MS);
  }
  function close() {
    clearTimeout(timer);
    clearTimeout(gap);
    closed = true;
    pending.length = 0;
  }
  function fail(why: string) {
    if (closed) return;
    close();
    failed(why);
  }
  async function flush() {
    if (closed || busy || locked || gap) return;
    const next = pending[0];
    if (!next) return ready?.(true);
    const pause = afterPaste - Date.now();
    if (submits(next.input) && pause > 0) {
      gap = setTimeout(() => { gap = undefined; void flush(); }, pause);
      return;
    }
    pending.shift();
    busy = true;
    typing = !next.wheels;
    ready?.(false);
    const sent = await send(next.input).catch(() => false);
    typing = false;
    busy = false;
    if (!sent) return fail("Input unconfirmed. Check the terminal before typing again.");
    if (closed) return;
    afterPaste = "raw" in next.input && !next.wheels && !submits(next.input) ? Date.now() + SUBMIT_GAP : 0;
    if (submits(next.input) && !pending.some((item) => submits(item.input))) submitted();
    void flush();
  }
  function push(input: Input) {
    if (closed || locked) return;
    const raw = "raw" in input ? input.raw : "";
    const bytes = utf8(raw).length;
    if (bytes > MAX_RAW) return fail("Paste a smaller section at a time.");
    if (submits(input)) submitting();
    const direction = Number(WHEEL.exec(raw)?.[1] ?? 0);
    const previous = pending.at(-1);
    if (previous?.wheels) {
      if (direction === previous.direction) {
        if (previous.wheels < WHEEL_BATCH && "raw" in previous.input) {
          previous.input.raw += raw;
          previous.wheels++;
        }
        return;
      }
      pending.pop();
    }
    const last = pending.at(-1);
    if (!direction && raw && last && "raw" in last.input && !submits(input) && !submits(last.input) && last.bytes + bytes <= MAX_RAW) {
      last.input.raw += raw;
      last.bytes += bytes;
    } else if (pending.length < MAX_PENDING) {
      pending.push({ input, wheels: Number(!!direction), bytes, direction });
    } else if (!direction) return fail("Typing paused. Check what reached the terminal.");
    void flush();
  }
  /** A picture must not race earlier typing or let another Enter join its submission. */
  async function message(submit: () => Promise<boolean>) {
    if (closed || busy || pending.length || locked) return false;
    beforeSend();
    locked = true;
    ready?.(false);
    try { return await submit(); }
    finally {
      locked = false;
      if (!closed) ready?.(true);
    }
  }
  return { push, message, close, get sending() {
    return sending || locked || typing || pending.some((item) => !item.wheels);
  } };
}
