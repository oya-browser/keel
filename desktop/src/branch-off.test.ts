// What a lane that branches off carries: what was said, capped, and nothing else.
import { describe, expect, it } from "vitest";
import { carried } from "./branch-off";
import type { Turn } from "./reduce";

const turn = (prompt: string, say: string, think = ""): Turn => ({
  id: prompt, key: null, prompt, steps: ["b:1", "c:x", "b:2"], blocks: { 1: { kind: "think", text: think }, 2: { kind: "say", text: say } },
  calls: {}, children: {}, failures: [], files: [], raw: 0, ended: true,
} as unknown as Turn);

describe("carried", () => {
  it("carries each prompt and the reply's prose, not its reasoning", () => {
    const note = carried("docs", [turn("fix the footer", "Done — the footer wraps now.", "secret plan")]);
    expect(note).toContain("continues “docs”");
    expect(note).toContain("Person: fix the footer");
    expect(note).toContain("Agent: Done — the footer wraps now.");
    expect(note).not.toContain("secret plan");
  });

  it("keeps the newest turns when the conversation is long, and caps the whole", () => {
    const turns = Array.from({ length: 30 }, (_, i) => turn(`ask ${i}`, "x".repeat(3_000)));
    const note = carried("docs", turns);
    expect(note).toContain("ask 29");
    expect(note).not.toContain("ask 0\n");
    expect(note.length).toBeLessThan(9_000);
  });
});
