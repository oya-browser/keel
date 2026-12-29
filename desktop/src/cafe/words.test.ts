// The café only quotes words an agent wrote, whichever agent it was.
import { expect, it } from "vitest";
import { cut, plain, speechOf } from "./words";
import type { ChildDetail } from "../subagents";

const detail = (items: [string, string][], truncated = false): ChildDetail => ({ items: items.map(([kind, text]) => ({ kind, text })), availability: "available", truncated });

it("quotes Claude's one whole result", () => {
  expect(speechOf(detail([["result", "**Ship it.** The [limit](x.ts) holds."]]))).toBe("Ship it. The limit holds.");
  expect(speechOf(detail([["result", "Ship"]], true))).toBeUndefined();
});
const FRAME = "[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. ", BILL = "\nagentId: a1b2 (use SendMessage with to: 'a1b2', summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 95711\ntool_uses: 8\nduration_ms: 42855</usage>";
it("leaves out what Claude Code wraps around a helper's words", () => {
  const said = (text: string) => speechOf(detail([["result", text]]));
  expect(said(`${FRAME}The report follows:\n  # Product brief\n  \n  **Verdict: build.** The look is settled.${BILL}`)).toBe("Verdict: build. The look is settled.");
  expect(said(`  <tools-used-before-summary>Read, Bash</tools-used-before-summary>\n  \n${FRAME}The report follows:\n  Ship.${BILL}`)).toBe("Ship.");
  expect(said(`Ship.${BILL}`)).toBe("Ship.");
  expect(said(`${FRAME}Something new: Ship.${BILL}`)).toBeUndefined();
});
it("quotes closing text from the others, and never what a tool printed", () => {
  expect(speechOf(detail([["tool", "Bash ls"], ["result", "a.ts"], ["text", "Two files."]]))).toBe("Two files.");
  expect(speechOf(detail([["text", "Listing"], ["tool", "Bash ls"], ["result", "a.ts"]]))).toBeUndefined();
  expect(speechOf(detail([]))).toBeUndefined();
  expect(speechOf()).toBeUndefined();
});
it("drops marks, code blocks and tables", () => {
  expect(plain("## Verdict\n- `a` is __fine__\n```ts\nx\n```\n| a | b |\n1. next")).toBe("a is fine next"); expect(plain("# Verdict")).toBe("Verdict");
});
it("cuts at a word and says so", () => {
  expect(cut("one two three four", 12)).toBe("one two…");
  expect(cut("short", 12)).toBe("short");
});
