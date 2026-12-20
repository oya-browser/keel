// Read-aloud: what is read of a turn, and which turns are read at all.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Turn } from "../../../desktop/src/reduce";
import { beforeSend, hush, isSpeaking, latestReply, readAloud, reading, reply, setReadAloud, speak, watcher } from "../src/speak";

const turn = (id: string, closed: string | undefined, say = "Done — the footer wraps now."): Turn => ({
  id, key: null, prompt: "fix it", steps: ["b:t", "c:x", "b:s"],
  blocks: { t: { kind: "think", text: "private reasoning" }, s: { kind: "say", text: say } },
  calls: {}, children: {}, failures: [], files: [], raw: 0, ended: !!closed, ...(closed ? { closed } : {}),
} as unknown as Turn);
test("a reply is its prose, without reasoning, markdown or code", () => {
  const text = reply(turn("1", "done", "## Fixed\nThe **footer** now wraps. See [the file](a.ts).\n```ts\nconst x = 1;\n```\n- `wrap` is on"));
  expect(text).toContain("Fixed");
  expect(text).toContain("The footer now wraps. See the file.");
  expect(text).toContain("code.");
  expect(text).toContain("wrap is on");
  expect(text).not.toMatch(/private reasoning|const x|\*\*|```|#/);
});

test("a long malformed link prefix leaves the following answer and link label readable", () => {
  const prefix = "[".repeat(64 * 1024);
  const trailing = "[open](".repeat(8 * 1024);
  const saved = turn("1", "done", prefix + "[Guide](doc)![icon](picture) " + trailing);
  expect(latestReply([saved])).toBe(saved);
  expect(reply(saved)).toBe(prefix + "Guide " + trailing);
});

class Utterance {
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;
  constructor(readonly text: string) {}
}

const said: Utterance[] = [];
const cancel = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  said.length = 0;
  cancel.mockReset();
  let on = "on";
  vi.stubGlobal("localStorage", { getItem: () => on, setItem: (_: string, value: string) => { on = value; } });
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  vi.stubGlobal("speechSynthesis", { speak: (u: Utterance) => said.push(u), cancel });
});
afterEach(() => {
  hush();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a watched open turn that ends done is read once, even across a split replay", () => {
  const seen = watcher();
  const open = { turns: [turn("1", undefined)] };
  const done = { turns: [turn("1", "done")] };
  seen(open, done);
  seen(done, done);
  seen(done, open);
  seen(open, done);
  said[0].onend?.();
  expect(said).toHaveLength(1);
});

test("the latest saved transcript can be played by hand without autoplaying on catch-up", () => {
  const saved = turn("1", "caught-up");
  watcher()({ turns: [] }, { turns: [saved] });
  expect(said).toHaveLength(0);
  speak(saved);
  expect(said[0].text).toBe(reply(saved));
});

test.each(["stopped", "failed", "interrupted"])("a turn that ended %s is not read", (closed) => {
  const ended = turn("1", closed);
  watcher()({ turns: [turn("1", undefined)] }, { turns: [ended] });
  speak(ended);
  expect(said).toHaveLength(0);
});

test("late and synchronous cancellation callbacks cannot interrupt the replacement", () => {
  speak(turn("1", "done"));
  cancel.mockImplementation(() => said[0].onerror?.());
  speak(turn("2", "done"));
  said[0].onstart?.();
  said[0].onend?.();
  expect(reading()).toBe("starting");
  said[1].onstart?.();
  expect(reading()).toBe("playing");
  const before = cancel.mock.calls.length;
  hush();
  said[1].onerror?.();
  expect(isSpeaking()).toBe(false);
  expect(reading()).toBe("idle");
  hush();
  expect(cancel).toHaveBeenCalledTimes(before + 2);
});

test("audio refusal offers a retry that can play synchronously from a user tap", () => {
  const saved = turn("1", "done");
  speak(saved);
  said[0].onerror?.();
  expect(reading()).toBe("blocked");
  expect(readAloud()).toBe(true);
  speak(saved);
  expect(said[1].text).toBe(reply(saved));
  said[1].onstart?.();
  expect(reading()).toBe("playing");
  said[1].onend?.();
  expect(reading()).toBe("idle");
  expect(vi.getTimerCount()).toBe(0);
});

test("a partial replay cannot make the retry button speak an older answer", () => {
  const saved = turn("1", "done");
  const latest = turn("2", "done", "Fresh.");
  speak(latest);
  said[0].onerror?.();
  expect(latestReply([saved])).toBe(latest);
  hush();
  expect(latestReply([saved])).toBe(saved);
  expect(latestReply([turn("3", "failed"), turn("4", "done", "")])).toBeUndefined();
});

test.each(["starting", "playing"])("a hung engine while %s releases the control for retry", (phase) => {
  speak(turn("1", "done"));
  if (phase === "playing") said[0].onstart?.();
  vi.runAllTimers();
  said[0].onstart?.();
  said[0].onend?.();
  expect(reading()).toBe("blocked");
  expect(isSpeaking()).toBe(false);
});

test("a synchronous engine failure can never block Send", () => {
  const fail = () => { throw new Error("unavailable"); };
  vi.stubGlobal("speechSynthesis", { speak: fail, cancel: fail });
  speak(turn("1", "done"));
  expect(reading()).toBe("blocked");
  expect(beforeSend).not.toThrow();
  expect(reading()).toBe("idle");
});

test("long replies advance in order without cutting an emoji or losing the next answer", () => {
  const text = "a".repeat(239) + "🛠" + "b".repeat(400);
  watcher()({ turns: [] }, { turns: [turn("1", "done", text), turn("2", "done", "Next.")] });
  expect(said).toHaveLength(1);
  for (const u of said) {
    expect(() => encodeURIComponent(u.text)).not.toThrow();
    u.onstart?.();
    u.onend?.();
  }
  expect(said.length).toBeGreaterThan(2);
  expect(said.map((u) => u.text).join("")).toBe(text + "Next.");
  expect(reading()).toBe("idle");
});

test("turning the setting off cancels the remaining text and suppresses new audio", () => {
  speak(turn("1", "done", "Long. ".repeat(200)));
  setReadAloud(false);
  said[0].onend?.();
  speak(turn("2", "done"));
  expect(said).toHaveLength(1);
  expect(isSpeaking()).toBe(false);
});

test("a completion while the page is hidden stays silent", () => {
  vi.stubGlobal("document", { visibilityState: "hidden" });
  speak(turn("1", "done"));
  expect(said).toHaveLength(0);
});

test("a storage refusal still permits opt-in for this visit", () => {
  const fail = () => { throw Error("denied"); };
  const previous = localStorage;
  vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
  expect(readAloud()).toBe(false);
  setReadAloud(true);
  expect(readAloud()).toBe(true);
  vi.stubGlobal("localStorage", previous);
  setReadAloud(false);
});

test("live and replayed prose skip both fence styles through a matching close or the end", () => {
  const answer = turn("1", "done", [
    "Before", " ~~~config", "value=private", "```", "also hidden", " ~~~", "After", "```js", "unclosed",
  ].join("\r\n"));
  watcher()({ turns: [] }, { turns: [answer] });
  said[0].onend?.();
  speak(answer);
  expect(said.map((u) => u.text.replace(/\s+/g, " "))).toEqual(["Before code. After code.", "Before code. After code."]);
});

test.each(["~~~", "```"])("quoted %s blocks stay private in automatic and manual playback", (marker) => {
  const answer = turn("1", "done", [
    "Before", "> > " + marker, "> > private", "> > " + marker,
    "> " + marker, "> more private", "After",
  ].join("\n"));
  watcher()({ turns: [] }, { turns: [answer] });
  said[0].onend?.();
  speak(answer);
  expect(said.map((u) => u.text.replace(/\s+/g, " "))).toEqual(["Before code. code. After", "Before code. code. After"]);
});

test("another window switching off reading interrupts the current chunk and updates controls", async () => {
  const browser = new EventTarget();
  vi.stubGlobal("window", browser);
  vi.resetModules();
  const voice = await import("../src/speak");
  const changed = vi.fn();
  const unsubscribe = voice.onReadAloud(changed);
  try {
    voice.speak(turn("1", "done"));
    said[0].onstart?.();
    changed.mockClear();
    localStorage.setItem("oya-factory.read-aloud", "off");
    browser.dispatchEvent(Object.assign(new Event("storage"), { key: "oya-factory.read-aloud" }));
    expect(voice.isSpeaking()).toBe(false);
    expect(changed).toHaveBeenCalled();
  } finally {
    unsubscribe();
    voice.hush();
  }
});
