// Exercise the terminal watch without a DOM. The screen records only changes requested by the feed.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Controller, State } from "../src/controller";
import { terminalStream } from "../src/terminal-stream";
import { REQUEST_MS } from "../src/api";
import { create } from "../src/store";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const size = { event: "size", data: '{"cols":40,"rows":30}' };
function setup() {
  const store = create({ status: { kind: "online" }, open: { scope: "a" } } as unknown as State);
  const stop = vi.fn();
  const watch = vi.fn<Controller["watch"]>(() => stop);
  const term = vi.fn<Controller["term"]>(async () => true);
  const screen = { state: vi.fn(), output: vi.fn(), size: vi.fn(), reset: vi.fn(), status: vi.fn(), ready: vi.fn() };
  const stream = terminalStream({ store, watch, term }, "one", screen);
  stream.restart();
  return { stream, store, watch, screen, term, stop };
}

test("a drop keeps the screen, rejects offline keys and replaces output at the next grid", async () => {
  const { stream, watch, screen, term } = setup();
  const [, each, end] = watch.mock.calls[0];
  each(size);
  stream.raw("x");
  stream.key("left");
  end("lost", true);
  stream.raw("dropped");
  await vi.advanceTimersByTimeAsync(1000);
  expect(watch).toHaveBeenCalledTimes(2);
  expect(screen.reset).toHaveBeenCalledOnce();
  expect(term.mock.calls).toEqual([[{ raw: "x" }]]);
  each(size);
  expect(screen.reset).toHaveBeenCalledOnce();
  watch.mock.calls[1][1](size);
  expect(screen.reset).toHaveBeenCalledTimes(2);
  stream.key("right");
  expect(term).toHaveBeenLastCalledWith({ key: "right" });
});

test("an explicit end stays ended until a manual retry", async () => {
  const { stream, watch, screen } = setup();
  const [, each, end] = watch.mock.calls[0];
  each(size);
  each({ event: "ended", data: "{}" });
  end(undefined, true);
  stream.restart();
  await vi.advanceTimersByTimeAsync(5000);
  expect(screen.state).toHaveBeenLastCalledWith("ended");
  expect(watch).toHaveBeenCalledOnce();
  stream.restart(true);
  expect(watch).toHaveBeenCalledTimes(2);
});

test("a stale terminal cannot type into the next project's lane", async () => {
  const { stream, store, watch, term } = setup();
  watch.mock.calls[0][1](size);
  stream.raw("x");
  stream.raw("y");
  store.set({ open: { scope: "b" } as State["open"] });
  await vi.advanceTimersByTimeAsync(0);
  stream.key("up");
  expect(term).toHaveBeenCalledOnce();
});

test("a split character is decoded once and a reset discards a partial character", () => {
  const { watch, screen } = setup();
  const each = watch.mock.calls[0][1];
  each(size);
  each({ event: "out", data: "8J8=" });
  each({ event: "out", data: "k6U=" });
  expect(screen.output).toHaveBeenLastCalledWith("📥");
  each({ event: "out", data: "8J8=" });
  each({ event: "reset", data: "{}" });
  each({ event: "out", data: "YQ==" });
  expect(screen.output).toHaveBeenLastCalledWith("a");
});

test("repeated size then EOF cannot cause an endless reconnect loop", async () => {
  const { stream, watch } = setup();
  for (let i = 0; i < 4; i++) {
    const [, each, end] = watch.mock.calls[i];
    each(size);
    end(undefined, true);
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(watch).toHaveBeenCalledTimes(4);
  stream.restart(true);
  expect(watch).toHaveBeenCalledTimes(5);
});

test("photo submission requires this lane’s live writer and cannot race a second tap", async () => {
  const { stream, store, watch } = setup();
  const send = vi.fn(async () => true);
  expect(await stream.message(send)).toBe(false);
  watch.mock.calls[0][1](size);
  const first = stream.message(send);
  expect(await stream.message(send)).toBe(false);
  expect(await first).toBe(true);
  store.set({ open: { scope: "b" } as State["open"] });
  expect(await stream.message(send)).toBe(false);
  stream.close();
  expect(send).toHaveBeenCalledOnce();
});

test("the lane lock survives replacing the input writer during submission", async () => {
  const { store, watch, stream, term } = setup();
  watch.mock.calls[0][1](size);
  store.set({ open: { ...store.get().open!, sending: true } });
  stream.restart();
  watch.mock.calls[1][1](size);
  stream.raw("x");
  stream.key("enter");
  const submit = vi.fn(async () => true);
  expect(await stream.message(submit)).toBe(false);
  expect(submit).not.toHaveBeenCalled();
  expect(term).not.toHaveBeenCalled();
  store.set({ open: { ...store.get().open!, sending: false } });
  stream.key("left");
  expect(term.mock.calls).toEqual([[{ key: "left" }]]);
});

test("a delayed key blocks a replacement writer and warns before discarding unsent text", async () => {
  const { stream, watch, term, screen } = setup();
  const order: string[] = [];
  term.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => {
    order.push("a");
    resolve(true);
  }, 70)));
  const photo = vi.fn(async () => { order.push("photo"); return true; });
  watch.mock.calls[0][1](size);
  stream.raw("a");
  stream.raw("b");
  stream.restart();
  expect(screen.status).toHaveBeenCalledWith(expect.stringContaining("unconfirmed"));
  expect(screen.ready).toHaveBeenLastCalledWith(false);
  expect(await stream.message(photo)).toBe(false);
  await vi.advanceTimersByTimeAsync(70);
  watch.mock.calls[1][1](size);
  expect(await stream.message(photo)).toBe(true);
  expect(order).toEqual(["a", "photo"]);
  expect(term).toHaveBeenCalledOnce();
});

test("a missing screen enables one explicit restore and waits for the current output to paint", async () => {
  const { watch, stream, term, screen } = setup();
  const restore = vi.fn(async () => {});
  watch.mock.calls[0][2]("closed", false, 409);
  expect(screen.state).toHaveBeenLastCalledWith("missing");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(watch).toHaveBeenCalledOnce();
  const first = stream.restore(restore);
  stream.raw("dropped");
  await stream.restore(restore);
  await first;
  expect(restore).toHaveBeenCalledOnce();
  expect(watch).toHaveBeenCalledTimes(2);
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  watch.mock.calls[1][1](size);
  stream.raw("early");
  watch.mock.calls[1][1]({ event: "out", data: "YQ==" });
  stream.key("enter");
  expect(await stream.message(async () => true)).toBe(false);
  expect(term).not.toHaveBeenCalled();
  screen.output.mock.calls[0][1]();
  expect(screen.state).toHaveBeenLastCalledWith("live");
  stream.raw("ok");
  expect(term.mock.calls).toEqual([[{ raw: "ok" }]]);
});

test("a silent new terminal times out and stale paint cannot unlock a later watch", async () => {
  const { watch, stream, screen, term } = setup();
  watch.mock.calls[0][2]("closed", false, 409);
  await stream.restore(async () => {});
  watch.mock.calls[1][1](size);
  watch.mock.calls[1][1]({ event: "out", data: "YQ==" });
  await vi.advanceTimersByTimeAsync(REQUEST_MS);
  expect(screen.state).toHaveBeenLastCalledWith("closed", expect.stringContaining("Reconnect"));
  stream.restart(true);
  watch.mock.calls[2][1](size);
  screen.output.mock.calls[0][1]();
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  expect(screen.state).toHaveBeenLastCalledWith("opening");
});

test("opening after exit waits for the last in-flight key and never replays it", async () => {
  const { watch, stream, term } = setup();
  const restore = vi.fn(async () => {});
  term.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(false), 70)));
  watch.mock.calls[0][1](size);
  stream.raw("a");
  watch.mock.calls[0][1]({ event: "ended", data: "{}" });
  const result = stream.restore(restore);
  expect(restore).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(70);
  await result;
  expect(restore).toHaveBeenCalledOnce();
  expect(term).toHaveBeenCalledOnce();
});

test("a dropped connection or a stale open callback can never launch a new terminal", async () => {
  const { watch, stream, store } = setup();
  const restore = vi.fn(async () => {});
  watch.mock.calls[0][2]("dropped", true);
  await stream.restore(restore);
  expect(restore).not.toHaveBeenCalled();
  stream.restart();
  watch.mock.calls[1][1]({ event: "ended", data: "{}" });
  const result = stream.restore(restore);
  store.set({ open: { scope: "other" } as State["open"] });
  await result;
  expect(watch).toHaveBeenCalledTimes(2);
});

test("failed recovery returns to a read-only reconnect, with no automatic retry", async () => {
  const { watch, stream, screen } = setup();
  watch.mock.calls[0][2]("missing", false, 409);
  const restore = vi.fn(async () => { throw Error("Check the computer"); });
  await stream.restore(restore);
  await stream.restore(restore);
  expect(restore).toHaveBeenCalledOnce();
  expect(screen.state).toHaveBeenLastCalledWith("closed", "Check the computer");
  expect(watch).toHaveBeenCalledOnce();
});

test.each(["reply", "lost"])("a launch with a %s response keeps a replacement tab read-only until paint", async (result) => {
  const { watch, stream, store, screen, term } = setup();
  watch.mock.calls[0][2]("closed", false, 409);
  let finish!: () => void;
  const flight = new Promise<void>((resolve, reject) => {
    finish = result === "reply" ? resolve : () => reject(Error("lost"));
  });
  const launch = stream.restore(() => flight);
  stream.close();
  const tab = terminalStream({ store, watch, term }, "one", screen);
  tab.restart();
  expect(screen.status).not.toHaveBeenCalled();
  expect(watch).toHaveBeenCalledOnce();
  finish();
  await launch;
  const each = watch.mock.calls[1][1];
  each(size);
  tab.raw("early");
  tab.key("enter");
  expect(term).not.toHaveBeenCalled();
  each({ event: "out", data: "YQ==" });
  screen.output.mock.calls[0][1]();
  tab.raw("ready");
  expect(term.mock.calls).toEqual([[{ raw: "ready" }]]);
});

const replay = { event: "size", data: '{"cols":40,"rows":30,"replay":true}' };
const caught = { event: "caught-up", data: "{}" };

test("repeated ring resets cannot extend the opening deadline and reconnect is actionable", async () => {
  const { watch, stream, term, screen, stop } = setup();
  const [, each] = watch.mock.calls[0];
  each(replay);
  for (let elapsed = 2000; elapsed < REQUEST_MS; elapsed += 2000) {
    await vi.advanceTimersByTimeAsync(2000);
    each({ event: "reset", data: '{"replay":true}' });
    each({ event: "out", data: btoa("partial screen") });
  }
  await vi.advanceTimersByTimeAsync(2000);
  expect(stop).toHaveBeenCalledOnce();
  expect(screen.state).toHaveBeenLastCalledWith("closed", expect.stringContaining("Reconnect"));
  each(caught);
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  stream.restart(true);
  const [, next] = watch.mock.calls[1];
  next(replay);
  next(caught);
  expect(screen.state).toHaveBeenLastCalledWith("live");
  stream.raw("ok");
  expect(term.mock.calls).toEqual([[{ raw: "ok" }]]);
});

test("the replay reveals a single complete UTF-8 screen and only its paint enables input", () => {
  const { watch, stream, screen, term } = setup();
  const [, each] = watch.mock.calls[0];
  each(replay);
  each({ event: "out", data: btoa("old\x1b[2J\xe2") });
  each({ event: "out", data: btoa("\x82\xac current") });
  expect(screen.reset).not.toHaveBeenCalled();
  expect(screen.output).not.toHaveBeenCalled();
  each(caught);
  expect(screen.reset).toHaveBeenCalledOnce();
  expect(screen.output).toHaveBeenCalledExactlyOnceWith("old\x1b[2J€ current", expect.any(Function));
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  screen.output.mock.calls[0][1]();
  stream.raw("once");
  expect(term.mock.calls).toEqual([[{ raw: "once" }]]);
  each({ event: "out", data: btoa("next") });
  expect(screen.output).toHaveBeenLastCalledWith("next");
});

test("a reset invalidates stale paint and an interrupted decoder before releasing the next grid", () => {
  const { watch, stream, screen, term } = setup();
  const [, each] = watch.mock.calls[0];
  each(replay);
  each({ event: "out", data: btoa("first\xe2") });
  each(caught);
  each({ event: "reset", data: '{"replay":true}' });
  screen.output.mock.calls[0][1]();
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  each({ event: "out", data: btoa("current") });
  each(caught);
  expect(screen.output).toHaveBeenLastCalledWith("current", expect.any(Function));
  screen.output.mock.calls[1][1]();
  stream.raw("ok");
  expect(term.mock.calls).toEqual([[{ raw: "ok" }]]);
});

test("a live keyboard becomes unavailable during a ring reset and returns only with the new paint", () => {
  const { watch, stream, screen, term } = setup();
  const [, each] = watch.mock.calls[0];
  each(replay);
  each(caught);
  expect(screen.state).toHaveBeenLastCalledWith("live");
  each({ event: "reset", data: '{"replay":true}' });
  expect(screen.state).toHaveBeenLastCalledWith("opening");
  expect(screen.ready).toHaveBeenLastCalledWith(false);
  each({ event: "out", data: btoa("replacement") });
  each(caught);
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  screen.output.mock.calls[0][1]();
  expect(screen.state).toHaveBeenLastCalledWith("live");
  stream.key("enter");
  expect(term.mock.calls).toEqual([[{ key: "enter" }]]);
});

test("an empty current terminal is usable but a restored terminal must produce real output", async () => {
  const { watch, stream, screen, term } = setup();
  const [, each, close] = watch.mock.calls[0];
  each(replay);
  each(caught);
  expect(screen.state).toHaveBeenLastCalledWith("live");
  close("missing", false, 409);
  await stream.restore(async () => {});
  const [, restored] = watch.mock.calls[1];
  restored(replay);
  restored(caught);
  stream.key("enter");
  expect(term).not.toHaveBeenCalled();
  restored({ event: "out", data: btoa("ready") });
  screen.output.mock.calls[0][1]();
  stream.raw("ok");
  expect(term.mock.calls).toEqual([[{ raw: "ok" }]]);
});

test("a queued Enter is cancelled on reset and explicitly reported even if the new grid paints quickly", async () => {
  const { watch, stream, term, screen } = setup();
  const [, each] = watch.mock.calls[0];
  each(replay);
  each(caught);
  stream.raw("typing");
  await vi.advanceTimersByTimeAsync(1);
  stream.key("enter");
  each({ event: "reset", data: '{"replay":true}' });
  expect(screen.status).toHaveBeenCalledWith(expect.stringContaining("unconfirmed"));
  const [, replacement] = watch.mock.calls[1];
  replacement(replay);
  replacement(caught);
  await vi.advanceTimersByTimeAsync(500);
  expect(term.mock.calls).toEqual([[{ raw: "typing" }]]);
  stream.key("enter");
  expect(term).toHaveBeenLastCalledWith({ key: "enter" });
});
