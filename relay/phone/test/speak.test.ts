// Read-aloud: what is read of a turn, and which turns are read at all.
import { expect, test } from "vitest";
import type { Turn } from "../../../desktop/src/reduce";
import { reply, watcher } from "../src/speak";

const turn = (id: string, closed: string | undefined, say = "Done — the footer wraps now."): Turn => ({
  id, key: null, prompt: "fix it", steps: ["b:t", "c:x", "b:s"],
  blocks: { t: { kind: "think", text: "private reasoning" }, s: { kind: "say", text: say } },
  calls: {}, children: {}, failures: [], files: [], raw: 0, ended: !!closed, ...(closed ? { closed } : {}),
} as unknown as Turn);
const view = (turns: Turn[], loaded = true) => ({ loaded, conv: { turns } });

test("a reply is its prose, without reasoning, markdown or code", () => {
  const text = reply(turn("1", "done", "## Fixed\nThe **footer** now wraps. See [the file](a.ts).\n```ts\nconst x = 1;\n```\n- `wrap` is on"));
  expect(text).toContain("Fixed");
  expect(text).toContain("The footer now wraps. See the file.");
  expect(text).toContain("code.");
  expect(text).toContain("wrap is on");
  expect(text).not.toMatch(/private reasoning|const x|\*\*|```|#/);
});

test("a turn watched open and ended done is read once", () => {
  const seen = watcher();
  expect(seen(view([turn("1", undefined)]))).toBeUndefined();
  expect(seen(view([turn("1", "done")]))?.id).toBe("1");
  expect(seen(view([turn("1", "done")]))).toBeUndefined();
});

test("a replay is never read: the turn was already over when the lane opened", () => {
  const seen = watcher();
  expect(seen(view([turn("1", undefined)], false))).toBeUndefined();
  expect(seen(view([turn("1", "done")]))).toBeUndefined();
});

test.each(["stopped", "failed", "interrupted"])("a turn that ended %s is not read", (closed) => {
  const seen = watcher();
  seen(view([turn("1", undefined)]));
  expect(seen(view([turn("1", closed)]))).toBeUndefined();
});

test("a cancelled reply ending late does not end the one reading now, and Stop always cancels", async () => {
  const said: { onend?: () => void; onerror?: () => void }[] = [];
  let cancels = 0;
  const g = globalThis as Record<string, unknown>;
  g.SpeechSynthesisUtterance = class { onend?: () => void; onerror?: () => void; constructor(public text: string) {} };
  g.speechSynthesis = { speak: (u: never) => said.push(u), cancel: () => cancels++ };
  g.localStorage = { getItem: () => "on", setItem() {} };
  const { speak, hush, isSpeaking } = await import("../src/speak");
  speak(turn("1", "done"));
  speak(turn("2", "done"));
  said[0].onerror?.();
  expect(isSpeaking()).toBe(true);
  const before = cancels;
  hush();
  expect(cancels).toBe(before + 1);
  expect(isSpeaking()).toBe(false);
  hush();
  expect(cancels).toBe(before + 2);
});
