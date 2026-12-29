// Timer and registration lifetimes for interrupting only the selected terminal.
import { afterEach, expect, it, vi } from "vitest";
import { exitTerminal, pasteInto, register, terminalConnected, terminalLease } from "./typers";

afterEach(() => vi.useRealTimers());
it("waits for terminal exit after the CLI's normal double-interrupt gesture", async () => {
  vi.useFakeTimers();
  const write = vi.fn();
  const unregister = register("handoff", write);
  const finished = vi.fn();
  const wait = exitTerminal("handoff").then(finished);
  expect(write.mock.calls).toEqual([["\x03"]]);
  await vi.advanceTimersByTimeAsync(200);
  expect(write.mock.calls).toEqual([["\x03"], ["\x03"]]);
  expect(finished).not.toHaveBeenCalled();
  unregister(); await wait;
  expect(finished).toHaveBeenCalledOnce();
  expect(terminalConnected("handoff")).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
it("does not send another interrupt if the first one exits", async () => {
  vi.useFakeTimers();
  const write = vi.fn();
  const unregister = register("first-exit", write);
  const wait = exitTerminal("first-exit");
  unregister(); await wait;
  await vi.advanceTimersByTimeAsync(500);
  expect(write).toHaveBeenCalledOnce();
});
it("times out without disconnecting or force-killing a terminal", async () => {
  vi.useFakeTimers();
  const unregister = register("timeout", vi.fn());
  const wait = expect(exitTerminal("timeout")).rejects.toThrow("did not exit");
  await vi.advanceTimersByTimeAsync(10_000); await wait;
  expect(terminalConnected("timeout")).toBe(true);
  unregister();
});
it("already exited terminals need no shutdown", async () => {
  await expect(exitTerminal("not-connected")).resolves.toBeUndefined();
});

it("invalidates paste leases as soon as force is sent, before the socket closes", async () => {
  vi.useFakeTimers();
  const write = vi.fn(), release = register("closing", write, { force: () => true });
  const lease = terminalLease("closing")!;
  expect(lease.current()).toBe(true);
  const exit = exitTerminal("closing", { force: true });
  expect(lease.current()).toBe(false);
  expect(terminalLease("closing")).toBeUndefined();
  expect(pasteInto("closing", "later")).toBe(false);
  expect(write).not.toHaveBeenCalled();
  release(); await exit;
});

it("rejects an abnormal disconnect without waiting for a replacement to exit", async () => {
  vi.useFakeTimers();
  const close = register("broken", vi.fn());
  const exit = exitTerminal("broken");
  close(false);
  await expect(exit).rejects.toThrow("disconnected");
  expect(vi.getTimerCount()).toBe(0);
});

it("drops the old interrupt and wait as soon as a replacement owns a lane", async () => {
  vi.useFakeTimers();
  const first = vi.fn(), next = vi.fn();
  const release = register("changed", first);
  const exit = exitTerminal("changed");
  const close = register("changed", next);
  await expect(exit).rejects.toThrow("changed");
  release();
  expect(terminalConnected("changed")).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(first).toHaveBeenCalledOnce(); expect(next).not.toHaveBeenCalled(); close();
});
