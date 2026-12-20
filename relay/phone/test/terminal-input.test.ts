// The mobile keyboard, toolbar and swipe stream share the same PTY. A slow request must not
// reorder input or leak its tail into another terminal.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { terminalInput } from "../src/terminal-input";

const RTT = 100;
const WHEEL = "\x1b[<64;4;3M";
beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

function setup(ok = true) {
  const sent: { at: number; data: string }[] = [];
  const failed = vi.fn();
  const queue = terminalInput(async (act) => {
    const data = "raw" in act ? act.raw : act.key;
    sent.push({ at: Date.now(), data });
    const steps = data.split(WHEEL).length - 1;
    await new Promise((resolve) => setTimeout(resolve, RTT + steps * 45));
    return ok;
  }, failed);
  const type = (raw: string) => queue.push({ raw });
  return { type, queue, sent, failed };
}

test("the first key is immediate and toolbar presses cannot jump ahead of typing", async () => {
  const { type, queue, sent } = setup();
  type("a");
  type("b");
  type("c");
  queue.push({ key: "left" });
  type("X");
  expect(sent).toEqual([{ at: 0, data: "a" }]);
  await vi.runAllTimersAsync();
  expect(sent.map((s) => s.data)).toEqual(["a", "bc", "left", "X"]);
});

test("a key ends the swipe instead of waiting a second for queued wheel steps", async () => {
  const { type, sent } = setup();
  for (let index = 0; index < 21; index++) type(WHEEL);
  await vi.advanceTimersByTimeAsync(150);
  type("a");
  await vi.runAllTimersAsync();
  expect(sent.at(-1)?.data).toBe("a");
  expect(sent.at(-1)!.at - 150).toBeLessThan(200);
});

test("closing during a slow request drops unsent keystrokes", async () => {
  const { type, queue, sent } = setup();
  type("a");
  type("b");
  queue.close();
  type("c");
  await vi.runAllTimersAsync();
  expect(sent.map((s) => s.data)).toEqual(["a"]);
});

test("a failed write is not retried and the rest of its command cannot execute", async () => {
  const { type, sent, failed } = setup(false);
  type("hello");
  type("\r");
  await vi.runAllTimersAsync();
  expect(sent).toHaveLength(1);
  expect(failed).toHaveBeenCalledOnce();
});

test("encoded bytes, not character count, bound a paste", () => {
  const { type, sent, failed } = setup();
  type("🔧".repeat(4097));
  expect(sent).toHaveLength(0);
  expect(failed).toHaveBeenCalledOnce();
});

test("a slow Enter acknowledges delivery without ever displaying the raw input", async () => {
  const status = vi.fn();
  const queue = terminalInput(() => new Promise((resolve) => setTimeout(() => resolve(true), 250)), vi.fn(), status);
  queue.push({ raw: "phrase\r" });
  expect(queue.sending).toBe(true);
  await vi.runAllTimersAsync();
  expect(status.mock.calls).toEqual([["Sending…"], ["Enter sent"], [""]]);
  expect(queue.sending).toBe(false);
});

test("a long delayed swipe has one outstanding report and at most one pending batch", async () => {
  const { type, sent } = setup();
  for (let n = 0; n < 200; n++) type(WHEEL);
  await vi.runAllTimersAsync();
  expect(sent.map((s) => s.data)).toEqual([WHEEL, WHEEL.repeat(2)]);
});

test("the first reversed step replaces stale scroll motion", async () => {
  const { type, sent } = setup();
  for (let n = 0; n < 25; n++) type(WHEEL);
  const forward = WHEEL.replace("<64", "<65");
  type(forward);
  await vi.runAllTimersAsync();
  expect(sent.map((s) => s.data)).toEqual([WHEEL, forward]);
});

test("Enter stays a separate keystroke after a buffered burst of typing", async () => {
  const { type, sent } = setup();
  for (const c of "text\r") type(c);
  await vi.runAllTimersAsync();
  expect(sent.map((s) => s.data)).toEqual(["t", "ext", "\r"]);
  expect(sent[2].at).toBeGreaterThanOrEqual(sent[1].at + RTT + 80);
});

test("photo submission cannot pass earlier typing or send twice during the Enter gap", async () => {
  const { type, queue, sent } = setup();
  const submit = vi.fn(() => new Promise<boolean>((done) => setTimeout(() => done(true), 80)));
  type("a");
  expect(await queue.message(submit)).toBe(false);
  await vi.advanceTimersByTimeAsync(RTT);
  const first = queue.message(submit);
  queue.push({ key: "enter" });
  expect(await queue.message(submit)).toBe(false);
  await vi.runAllTimersAsync();
  expect(await first).toBe(true);
  expect(submit).toHaveBeenCalledOnce();
  expect(sent.map((s) => s.data)).toEqual(["a"]);
});

test.each(["toolbar", "return", "photo"])("%s submission interrupts speech immediately, ordinary keys do not", async (action) => {
  const cancel = vi.fn();
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  vi.stubGlobal("speechSynthesis", { cancel });
  vi.stubGlobal("localStorage", { getItem: () => "off" });
  try {
    const { queue, type } = setup();
    type("x");
    expect(cancel).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    if (action === "toolbar") queue.push({ key: "enter" });
    if (action === "return") type("\r");
    if (action === "photo") expect(await queue.message(async () => true)).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    queue.close();
    await vi.runAllTimersAsync();
  } finally { vi.unstubAllGlobals(); }
});
