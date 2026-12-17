// Timeouts must free the underlying request, including one still waiting for headers.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../src/api";
import { Direct } from "../src/direct";
import { utf8 } from "../src/bytes";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(response?: () => Response) {
  let signal: AbortSignal;
  const direct = new Direct({
    changed: () => {},
    ask: async (_, init) => {
      signal = init!.signal!;
      return response ? response() : new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    },
  });
  direct.retry();
  return { calls: api(direct, () => undefined, () => {}), cancelled: () => signal.aborted, direct };
}

test("a send waiting for headers is aborted within ten seconds", async () => {
  const { calls, cancelled } = setup();
  const check = expect(calls.post("/send")).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cancelled()).toBe(true);
  await check;
});

test("leaving a lane stops a request even before headers without marking the computer offline", async () => {
  const { calls, cancelled, direct } = setup();
  const stream = calls.stream("/events");
  const check = expect(stream.events.next()).rejects.toThrow();
  stream.stop();
  expect(cancelled()).toBe(true);
  await check;
  expect(direct.status.kind).toBe("online");
});

test("a stalled body releases its reader even for a fetch adapter that ignores abort after headers", async () => {
  const cancel = vi.fn();
  const { calls } = setup(() => new Response(new ReadableStream({ cancel })));
  const check = expect(calls.get("/projects")).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cancel).toHaveBeenCalledOnce();
  await check;
});

test("an event stream that never starts fails even when the server sends comments", async () => {
  const { calls, cancelled } = setup(() => new Response(new ReadableStream({ start: (c) => c.enqueue(utf8(": ping\n\n")) })));
  const stream = calls.stream("/api/chat/events");
  const check = expect(stream.events.next()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cancelled()).toBe(true);
  await check;
});

test("a JSON answer keeps characters split across network chunks intact", async () => {
  const bytes = utf8('["🔧"]');
  const { calls } = setup(() => new Response(new ReadableStream({ start(c) {
    c.enqueue(bytes.slice(0, 3));
    c.enqueue(bytes.slice(3));
    c.close();
  } })));
  expect(await calls.get("/projects")).toEqual(["🔧"]);
});

test("a revoked pairing is reported at headers even if the refusal's body stalls", async () => {
  const { direct } = setup(() => new Response(new ReadableStream(), { status: 401 }));
  const revoked = vi.fn();
  const calls = api(direct, () => "fixture", revoked);
  await expect(calls.get("/projects")).rejects.toMatchObject({ status: 401 });
  expect(revoked).toHaveBeenCalledOnce();
});

test("a live stream accepts keepalives but a silent connection eventually releases the reader", async () => {
  let send!: ReadableStreamDefaultController<Uint8Array>;
  const { calls, cancelled } = setup(() => new Response(new ReadableStream({ start(c) { send = c; } })));
  const stream = calls.stream("/events");
  const hello = stream.events.next();
  send.enqueue(utf8("event: connected\ndata: {}\n\n"));
  expect((await hello).value).toMatchObject({ event: "connected" });
  const lost = expect(stream.events.next()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(30_000);
  send.enqueue(utf8(": ping\n\n"));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(cancelled()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  await lost;
  expect(cancelled()).toBe(true);
});

test("returning early from a live stream cancels its body and unlocks the reader", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({ start(c) { c.enqueue(utf8("data: hello\n\n")); }, cancel });
  const { calls } = setup(() => new Response(body));
  for await (const message of calls.stream("/test").events) {
    expect(message.data).toBe("hello");
    break;
  }
  expect(body.locked).toBe(false);
  expect(cancel).toHaveBeenCalledOnce();
});

test.each(["line", "fields"])("an oversized unfinished event (%s) closes its underlying reader", async (kind) => {
  const cancel = vi.fn();
  const part = "a".repeat(32 * 1024);
  const frame = utf8(kind === "line" ? part : "data: " + part + "\n");
  const { calls } = setup(() => new Response(new ReadableStream({
    start(control) { control.enqueue(utf8("event: ready\ndata: {}\n\n")); },
    pull(control) { control.enqueue(frame); },
    cancel,
  })));
  const stream = calls.stream("/test");
  expect((await stream.events.next()).value).toMatchObject({ event: "ready" });
  await expect(stream.events.next()).rejects.toThrow("too large");
  expect(cancel).toHaveBeenCalledOnce();
});
