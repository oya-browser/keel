// Send physical and on-screen keys through one writer. Only scroll motion is replaceable.
// In particular, a failed request may have reached the PTY, so never replay it or its suffix.
import { utf8 } from "./bytes";

type Input = { raw: string } | { key: string };
type Item = { input: Input; wheels: number; bytes: number };
/** The daemon accepts at most 16 KiB of raw input, measured as UTF-8. */
const MAX_RAW = 16 * 1024;
const MAX_PENDING = 32;
const SLOW_MS = 150;
const SENT_MS = 950;
/** The daemon paces each wheel step at 45 ms. Keep the extra wait under 100 ms per batch. */
const WHEEL_BATCH = 2;
const WHEEL = /^\x1b\[<6[45];\d+;\d+M$/;

/** A writer belongs to a single live terminal stream. Closing discards its unsent tail. */
export function terminalInput(send: (input: Input) => Promise<boolean>, failed: (why: string) => void, status?: (message: string) => void) {
  const pending: Item[] = [];
  let busy = false;
  let closed = false;
  let sending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function submitting() {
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
    closed = true;
    pending.length = 0;
  }
  function fail(why: string) {
    if (closed) return;
    close();
    failed(why);
  }
  async function flush() {
    if (closed || busy) return;
    const next = pending.shift();
    if (!next) return;
    busy = true;
    const sent = await send(next.input).catch(() => false);
    busy = false;
    if (!sent) return fail("Input unconfirmed. Check the terminal before typing again.");
    if (!closed && submits(next.input) && !pending.some((item) => submits(item.input))) submitted();
    void flush();
  }
  function submits(input: Input) {
    return "key" in input ? input.key === "enter" : /[\r\n]/.test(input.raw);
  }

  function push(input: Input) {
    if (closed) return;
    if (submits(input)) submitting();
    const raw = "raw" in input ? input.raw : "";
    const bytes = utf8(raw).length;
    const wheels = Number(WHEEL.test(raw));
    if (bytes > MAX_RAW) return fail("Paste a smaller section at a time.");
    // A key ends a swipe. Do not hold it behind a backlog of inertial scrolling.
    if (!wheels) while (pending.at(-1)?.wheels) pending.pop();
    const last = pending.at(-1);
    if (raw && last && "raw" in last.input && !!last.wheels === !!wheels &&
        last.wheels < WHEEL_BATCH && last.bytes + bytes <= MAX_RAW) {
      last.input.raw += raw;
      last.bytes += bytes;
      last.wheels += wheels;
    } else if (pending.length < MAX_PENDING) {
      pending.push({ input, wheels, bytes });
    } else if (!wheels) return fail("Typing paused. Check what reached the terminal.");
    void flush();
  }
  return { push, close, get sending() { return sending; } };
}
