// Dictation's rules, against a fake recognizer: it writes, never sends, and every listen ends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { available, said, start } from "./dictation";

class Fake {
  static last: Fake;
  continuous = false; interimResults = false; lang = "";
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { Fake.last = this; }
  start() {}
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
  hear(...parts: [string, boolean][]) {
    this.onresult?.({ resultIndex: 0, results: parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });
  }
}
const scope = { webkitSpeechRecognition: Fake, isSecureContext: true };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("dictation", () => {
  it("is unavailable without a recognizer, and on a page that is not secure", () => {
    expect(available({})).toBe(false);
    expect(available({ ...scope, isSecureContext: false })).toBe(false);
    expect(available(scope)).toBe(true);
    expect(start({ base: "", onText() {}, onEnd() {}, scope: {} })).toBeUndefined();
  });

  it("replaces its guess in place after what was already typed", () => {
    const text: string[] = [];
    start({ base: "Hi", onText: (t) => text.push(t), onEnd() {}, scope });
    Fake.last.hear(["fix the", false]);
    Fake.last.hear(["fix the footer", true]);
    expect(text).toEqual(["Hi fix the", "Hi fix the footer"]);
  });

  it("drops a result that arrives after an abort, so Send never gets words twice", () => {
    const text: string[] = [], ends: string[] = [];
    const l = start({ base: "", onText: (t) => text.push(t), onEnd: (w) => ends.push(w), scope })!;
    l.abort();
    Fake.last.hear(["late", true]);
    expect(text).toEqual([]);
    expect(ends).toEqual(["done"]);
  });

  it.each([["not-allowed", "mic-denied"], ["service-not-allowed", "speech-denied"], ["network", "network"], ["no-speech", "nothing-heard"], ["bad-grammar", "failed"]])("says %s as %s", (error, why) => {
    const ends: string[] = [];
    start({ base: "", onText() {}, onEnd: (w) => ends.push(w), scope });
    Fake.last.onerror?.({ error });
    Fake.last.onend?.();
    expect(ends).toEqual([why]);
    expect(why === "done" ? undefined : said(why as never)).toBeTruthy();
  });

  it("ends silence as nothing heard, and a listen that never ends at its ceiling", () => {
    const ends: string[] = [];
    start({ base: "", onText() {}, onEnd: (w) => ends.push(w), scope });
    Fake.last.onend?.();
    expect(ends).toEqual(["nothing-heard"]);
    const stuck: string[] = [];
    start({ base: "", onText() {}, onEnd: (w) => stuck.push(w), scope });
    Fake.last.stop = () => {};
    vi.advanceTimersByTime(61_000);
    expect(stuck).toEqual(["ceiling"]);
  });
});
