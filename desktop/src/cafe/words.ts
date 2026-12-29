// What is said in the café. Only words an agent really wrote, and never a tool's output as if spoken.
import type { ChildDetail } from "../subagents";
import { SAY_CHARS } from "./constants";

const FRAME = "[Subagent hand-back]", REPORT = "The report follows:\n";
/** Claude Code wraps what a helper wrote: a note to its own agent before it, an id and a bill after.
 *  A wrapper that no longer looks like this one is not quoted at all. */
export function unwrapped(text: string): string {
  const report = text.indexOf(REPORT), bill = text.lastIndexOf("\nagentId: ");
  if (text.includes(FRAME) && report < 0) return "";
  const from = text.includes(FRAME) ? report + REPORT.length : 0;
  return text.slice(from, bill >= from ? bill : undefined).replace(/^\s*<tools-used-before-summary>.*<\/tools-used-before-summary>/, "");
}
/** Markdown as someone would say it: no marks, no code blocks, one line. A title is not said, unless it is all there is. */
export function plain(text: string): string {
  const untitled = text.replace(/^\s*#+\s.*$/gm, ""), said = untitled.trim() ? untitled : text;
  return said.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:[-*+]|\d+\.|#+|>)\s+/gm, "")
    .replace(/^\s*\|.*$/gm, " ").replace(/(\*\*|__|~~|`)/g, "").replace(/\s+/g, " ").trim();
}
/** Cut at a word, and marked as cut. */
export function cut(text: string, limit = SAY_CHARS): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit - 1), space = head.lastIndexOf(" ");
  return `${(space > limit / 2 ? head.slice(0, space) : head).replace(/[\s,;:.]+$/, "")}…`;
}
/** A helper's closing words. Claude files them as one whole `result`; for the others a `result` is
 *  what a tool printed, so only text that came last counts. Nothing to quote is nothing said. */
export function speechOf(detail?: ChildDetail): string | undefined {
  const items = detail?.items ?? [], end = items.at(-1);
  const said = end?.kind === "text" ? end.text : items.length === 1 && end?.kind === "result" && !detail?.truncated ? unwrapped(end.text) : "";
  return cut(plain(said)) || undefined;
}
