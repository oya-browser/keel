// Exercise the terminal watch without a DOM. The screen records only changes requested by the feed.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Controller, State } from "../src/controller";
import { terminalStream } from "../src/terminal-stream";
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
