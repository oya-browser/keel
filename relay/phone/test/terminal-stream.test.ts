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
  const screen = { state: vi.fn(), output: vi.fn(), size: vi.fn(), reset: vi.fn() };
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
