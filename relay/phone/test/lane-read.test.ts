// Exercise the real journal and transcript folds with a deterministic local speech engine.
// No frame timer runs between stream records unless the test explicitly advances it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Api } from "../src/api";
import { EMPTY } from "../src/fold";
import { readLane } from "../src/lane-read";
import { hush, latestReply, speak } from "../src/speak";
import type { ServerEvent } from "../src/sse";

const heard: string[] = [];
const event = (event: string, data: unknown) => ({ event, data: JSON.stringify(data) });
const ready = event("caught-up", {});
const frames = (turn: string, reason = "done") => [
  { op: "open", turn, prompt: "Check", replayed: true },
  { op: "text", turn, step: "reasoning", kind: "think", append: "Do not read this" },
  { op: "text", turn, step: "words", kind: "say", append: turn },
  { op: "close", turn, reason },
];
const journal = (seq: number, data: unknown, kind = "turn") => event("record", { seq, event: kind, data });
const steps = (transcript: boolean) => (seq: number, data: unknown) => transcript ? event("turn", data) : journal(seq, data);

beforeEach(() => {
  vi.useFakeTimers();
  heard.length = 0;
  vi.stubGlobal("localStorage", { getItem: () => "on" });
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
  vi.stubGlobal("speechSynthesis", {
    cancel() {},
    speak(u: { text: string; onstart(): void; onend(): void }) {
      heard.push(u.text);
      u.onstart();
      u.onend();
    },
  });
});
afterEach(() => {
  hush();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function lane(agent: string, transcript: boolean, ...streams: ServerEvent[][]) {
  const stream = vi.fn(() => {
    const records = streams.shift()!;
    let stop!: () => void;
    const end = new Promise<void>((resolve) => { stop = resolve; });
    async function* events() { yield* records; await end; }
    return { events: events(), stop };
  });
  const draw = vi.fn();
  const reader = readLane({ stream } as unknown as Api, {
    project: "project", transcript, initial: EMPTY, reconcile: false,
    info: () => ({ id: "lane", title: "Test", session: "s", agent, interface: transcript ? "terminal" : "chat",
      follows: transcript, known: true, isolated: false, running: false, elsewhere: false }),
    draw, shown() {}, accepted() {},
  });
  return { reader, draw, stream };
}

for (const transcript of [false, true]) {
  const feed = transcript ? "Terminal" : "Chat";
  const record = steps(transcript);
  test.each(["codex", "claude"])(feed + " reads %s replies exactly once before the first paint", async (agent) => {
    const running = frames("Already running");
    const split = frames("Separate records");
    const { reader, draw } = lane(agent, transcript, [
      record(1, frames("History")), record(2, running.slice(0, -1)), ready,
      record(3, running.slice(-1)), record(4, frames("All at once")),
      record(5, split.slice(0, -1)), record(6, split.slice(-1)), record(7, split),
      record(8, frames("Stopped", "stopped")), record(9, frames("Failed", "failed")),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual(["Already running", "All at once", "Separate records"]);
    expect(draw).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(heard).toHaveLength(3);
    expect(draw).toHaveBeenCalledOnce();
    reader.close();
  });

  test(feed + " reconnect replays silently and the next live answer is read", async () => {
    const { reader } = lane("claude", transcript,
      [ready, record(1, frames("First"))],
      [record(2, frames("During disconnect")), ready, record(3, frames("Fresh"))]);
    await vi.runAllTimersAsync();
    reader.restart();
    await vi.runAllTimersAsync();
    reader.close();
    expect(heard).toEqual(["First", "Fresh"]);
  });

  test(feed + " retry advances to an answer finished offline only after catch-up", async () => {
    vi.stubGlobal("speechSynthesis", {
      cancel() {},
      speak(u: { text: string; onerror(): void }) { heard.push(u.text); u.onerror(); },
    });
    const { reader } = lane("codex", transcript,
      [record(1, frames("Older")), ready, record(2, frames("Blocked"))],
      [record(1, frames("Older")), ready],
      [record(2, frames("Blocked")), record(3, frames("Finished offline")), ready]);
    await vi.runAllTimersAsync();
    reader.restart();
    await vi.runAllTimersAsync();
    expect(latestReply(reader.current.conv.turns)?.key).toBe("Blocked");
    reader.restart();
    await vi.runAllTimersAsync();
    expect(heard).toEqual(["Blocked"]);
    speak(latestReply(reader.current.conv.turns)!);
    expect(heard).toEqual(["Blocked", "Finished offline"]);
    reader.close();
  });

  test(feed + " pagination cannot trigger audio", async () => {
    const cut = transcript ? event("truncated", {}) : event("page", { before: "prev" });
    const { reader, stream } = lane("codex", transcript,
      [cut, record(2, frames("Recent")), ready],
      [record(1, frames("Earlier")), record(2, frames("Recent")), ready]);
    await vi.runAllTimersAsync();
    reader.earlier();
    await vi.runAllTimersAsync();
    expect(stream).toHaveBeenCalledTimes(2);
    expect(reader.current.conv.turns).toHaveLength(2);
    expect(heard).toEqual([]);
    reader.close();
  });
}

test("a live snapshot or transcript append is history, even after catch-up", async () => {
  const { reader } = lane("claude", false, [ready, journal(1, { frames: frames("Previous") }, "snapshot"),
    journal(2, { frames: frames("Appended") }, "append"), journal(3, frames("New"))]);
  await vi.runAllTimersAsync();
  reader.close();
  expect(heard).toEqual(["New"]);
});

test("a closed lane cannot read a buffered answer", async () => {
  const { reader } = lane("codex", false, [ready, journal(1, frames("Buffered"))]);
  reader.close();
  await vi.runAllTimersAsync();
  expect(heard).toEqual([]);
});

test.each([false, true])("history recovers startup suggestions without replacing newer capabilities (live %s)", async (live) => {
  const capabilities = (seq: number, name: string) => journal(seq, { commands: [{ name }] }, "capabilities");
  const recent = [journal(3, frames("Recent")), ...(live ? [capabilities(4, "new")] : []), ready];
  const { reader } = lane("codex", false, [event("page", { before: "prev" }), ...recent],
    [capabilities(1, "first"), journal(2, frames("Earlier")), ...recent]);
  await vi.runAllTimersAsync();
  reader.earlier();
  await vi.runAllTimersAsync();
  expect(reader.current.conv.turns).toHaveLength(2);
  expect(reader.current.capabilities?.commands).toEqual([live ? "/new" : "/first"]);
  reader.close();
});
